import { Router } from 'express';
import { z } from 'zod';
import { hash } from 'bcryptjs';
import { pool, withTransaction } from '../config/database';
import { ApiResponse } from '../utils/apiResponse';
import { PERMISSIONS, ROLES, ROLE_LABELS, hasPermission } from '../auth/permissions';
import { usernameField } from '../auth/username';
import { notify, passwordChangedEmail } from '../modules/auth/security-mail';
import { safe, permit, uuid, text, date, optionalId, amount, fail, insert, update, audit, site } from '../modules/management/shared';

const password=z.string().min(12).max(72).refine(v=>Buffer.byteLength(v)<=72,'Maximum 72 password bytes');
const userSchema=z.object({email:z.string().trim().email().max(255).transform(v=>v.toLowerCase()),full_name:text,username:usernameField.optional(),role:z.enum(ROLES),is_active:z.boolean().default(true),password:password.optional()}).strict();
const definitions = {
 departments:{table:'departments',permission:'settings.manage',schema:z.object({code:z.string().trim().min(1).max(50),name:text,is_active:z.boolean()}).strict()},
 // departments.cost_center_code is kept only as history; cost_centers is the editable record.
 'cost-centers':{table:'cost_centers',permission:'settings.manage',schema:z.object({code:z.string().trim().min(1).max(50),name:text,department_id:optionalId,is_active:z.boolean()}).strict()},
 projects:{table:'projects',permission:'projects.manage',schema:z.object({code:text,name:text,status:z.enum(['PLANNED','ACTIVE','ON_HOLD','COMPLETED','CANCELLED']),start_date:date.nullable().optional(),end_date:date.nullable().optional()}).strict()},
 sites:{table:'sites',permission:'sites.manage',schema:z.object({project_id:uuid,code:text,name:text,address:z.string().max(2000).nullable().optional(),status:z.enum(['ACTIVE','INACTIVE','CLOSED'])}).strict()},
 warehouses:{table:'warehouses',permission:'warehouses.manage',schema:z.object({code:text,name:text,location:text,capacity:amount,warehouse_type:z.enum(['CENTRAL','REGIONAL','SITE']),site_id:optionalId,cost_center_id:optionalId,is_active:z.boolean()}).strict()},
} as const;
export function createAdminRouter() {
 const r=Router();
 r.use(permit('users.read'));
 r.get('/roles',safe(async(req,res)=>{
  const result=await pool.query('SELECT id,role_name,description FROM roles WHERE organization_id=$1 AND role_name=ANY($2::text[]) ORDER BY role_name',[req.auth!.organizationId,ROLES]);
  res.json(ApiResponse.success({rows:result.rows.map(row=>({id:row.role_name,database_id:row.id,name:ROLE_LABELS[row.role_name as keyof typeof ROLE_LABELS],description:row.description,permissions:PERMISSIONS[row.role_name as keyof typeof PERMISSIONS]}))}));
 }));
 r.get('/users',safe(async(req,res)=>{
  const users=await pool.query(`SELECT id,email,username,full_name,role,role_id,is_active,created_at,
    ARRAY(SELECT project_id FROM user_project_access WHERE user_id=u.id) project_ids,
    ARRAY(SELECT warehouse_id FROM user_warehouse_access WHERE user_id=u.id) warehouse_ids,
    ARRAY(SELECT site_id FROM user_site_access WHERE user_id=u.id) site_ids FROM users u WHERE organization_id=$1 ORDER BY full_name`,[req.auth!.organizationId]);
  res.json(ApiResponse.success({rows:users.rows.map(u=>({...u,permissions:PERMISSIONS[u.role as keyof typeof PERMISSIONS]??[]}))}));
 }));
 r.post('/users',permit('users.create'),safe(async(req,res)=>{
  const v=userSchema.parse(req.body); if(!v.password) fail('A password of at least 12 characters is required.',400);
  const a=req.auth!;
  const row=await withTransaction(async c=>{
   const {password:secret,...data}=v;
   const u=await insert(c,'users',{...data,organization_id:a.organizationId,password_hash:await hash(secret!,12)});
   await audit(c,a,'USER_CREATED',{user_id:u.id,role:u.role}); delete u.password_hash; return u;
  }); res.status(201).json(ApiResponse.success({row}));
 }));
 r.patch('/users/:id',permit('users.update'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),v=userSchema.omit({password:true}).partial().strict().parse(req.body),a=req.auth!;
  if(v.is_active===false && !hasPermission(a.role,'users.deactivate')) fail('You cannot deactivate accounts.',403);
  const row=await withTransaction(async c=>{
   await c.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE',[a.organizationId]);
   const old=(await c.query('SELECT id,role,is_active FROM users WHERE id=$1 AND organization_id=$2 FOR UPDATE',[id,a.organizationId])).rows[0];
   if(!old) fail('User not found.',404);
   if(id===a.userId && (v.role && v.role!==old.role || v.is_active===false)) fail('You cannot change your own role or deactivate your own account.');
   if(old.role==='ADMIN' && old.is_active && (v.role && v.role!=='ADMIN' || v.is_active===false)) {
    const count=await c.query(`SELECT count(*)::int n FROM users WHERE organization_id=$1 AND role='ADMIN' AND is_active`,[a.organizationId]);
    if(count.rows[0].n<=1) fail('The last active administrator must be retained.');
   }
   const u=await update(c,'users',id,a.organizationId,v);
   // Revoke old sessions whenever identity, role or activation changes.
   await c.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[id]);
   await audit(c,a,'USER_UPDATED',{user_id:id,before:old,after:v}); delete u.password_hash; return u;
  });res.json(ApiResponse.success({row}));
 }));
 r.post('/users/:id/password',permit('users.update'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),v=z.object({password}).strict().parse(req.body),a=req.auth!;
  const email=await withTransaction(async c=>{ const row=await update(c,'users',id,a.organizationId,{password_hash:await hash(v.password,12)}); await c.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[id]); await audit(c,a,'PASSWORD_RESET',{user_id:row.id}); return row.email as string; });
  // After commit, once per change; delivery failure cannot undo it.
  void notify(email,passwordChangedEmail(new Date(),'administrator'),'password-changed');
  res.json(ApiResponse.success(null,'Password reset; previous sessions revoked.'));
 }));
 r.put('/users/:id/access',permit('users.update'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),a=req.auth!,v=z.object({project_ids:z.array(uuid),site_ids:z.array(uuid),warehouse_ids:z.array(uuid)}).strict().parse(req.body);
  await withTransaction(async c=>{
   if(!(await c.query('SELECT id FROM users WHERE id=$1 AND organization_id=$2 FOR UPDATE',[id,a.organizationId])).rowCount) fail('User not found.',404);
   for(const [ids,table] of [[v.project_ids,'projects'],[v.site_ids,'sites'],[v.warehouse_ids,'warehouses']] as const) {
    const count=await c.query(`SELECT count(*)::int n FROM ${table} WHERE organization_id=$1 AND id=ANY($2::uuid[])`,[a.organizationId,ids]);
    if(count.rows[0].n!==new Set(ids).size) fail('Access assignments must belong to your organization.',403);
   }
   const sites=await c.query('SELECT project_id FROM sites WHERE id=ANY($1::uuid[])',[v.site_ids]);
   if(sites.rows.some(s=>!v.project_ids.includes(s.project_id))) fail('Site assignments require the related project assignment.');
   const wh=await c.query('SELECT site_id FROM warehouses WHERE id=ANY($1::uuid[])',[v.warehouse_ids]);
   if(wh.rows.some(w=>w.site_id && !v.site_ids.includes(w.site_id))) fail('Site warehouses require the related site assignment.');
   for(const [ids,table,column] of [[v.project_ids,'user_project_access','project_id'],[v.site_ids,'user_site_access','site_id'],[v.warehouse_ids,'user_warehouse_access','warehouse_id']] as const) {
    await c.query(`DELETE FROM ${table} WHERE user_id=$1`,[id]);
    for(const resource of new Set(ids)) await c.query(`INSERT INTO ${table}(user_id,${column},organization_id) VALUES($1,$2,$3)`,[id,resource,a.organizationId]);
   }
   await c.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[id]);
   await audit(c,a,'ACCESS_ASSIGNED',{user_id:id,...v});
  });res.json(ApiResponse.success(null));
 }));
 // Requests sent from the public "Request an account" form (auth.routes.ts).
 r.get('/access-requests',safe(async(req,res)=>{
  const rows=await pool.query(`SELECT r.id,r.full_name,r.email,r.requested_role,r.status,r.created_at,r.reviewed_at,u.full_name reviewed_by
    FROM access_requests r LEFT JOIN users u ON u.id=r.reviewed_by WHERE r.organization_id=$1
    ORDER BY (r.status='PENDING') DESC, r.created_at DESC LIMIT 500`,[req.auth!.organizationId]);
  res.json(ApiResponse.success({rows:rows.rows}));
 }));
 r.post('/access-requests/:id/approve',permit('users.create'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),a=req.auth!;
  const row=await withTransaction(async c=>{
   const request=(await c.query(`SELECT * FROM access_requests WHERE id=$1 AND organization_id=$2 FOR UPDATE`,[id,a.organizationId])).rows[0];
   if(!request) fail('Request not found.',404);
   if(request.status!=='PENDING') fail('This request has already been reviewed.');
   if((await c.query('SELECT 1 FROM users WHERE lower(email)=$1',[request.email])).rowCount) fail('An account with this email already exists.');
   const u=await insert(c,'users',{organization_id:a.organizationId,email:request.email,full_name:request.full_name,role:request.requested_role,is_active:true,password_hash:request.password_hash});
   await c.query(`UPDATE access_requests SET status='APPROVED',reviewed_by=$2,reviewed_at=now(),user_id=$3 WHERE id=$1`,[id,a.userId,u.id]);
   await audit(c,a,'ACCESS_REQUEST_APPROVED',{request_id:id,user_id:u.id,role:u.role});
   delete u.password_hash; return u;
  });res.json(ApiResponse.success({row},'Account created. Assign projects and warehouses under Users > Access.'));
 }));
 r.post('/access-requests/:id/reject',permit('users.update'),safe(async(req,res)=>{
  const id=uuid.parse(req.params.id),a=req.auth!;
  await withTransaction(async c=>{
   const done=await c.query(`UPDATE access_requests SET status='REJECTED',reviewed_by=$3,reviewed_at=now() WHERE id=$1 AND organization_id=$2 AND status='PENDING' RETURNING id`,[id,a.organizationId,a.userId]);
   if(!done.rowCount) fail('Request not found or already reviewed.',404);
   await audit(c,a,'ACCESS_REQUEST_REJECTED',{request_id:id});
  });res.json(ApiResponse.success(null));
 }));
 for(const [route,d] of Object.entries(definitions)) {
  r.get('/'+route,safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT * FROM ${d.table} WHERE organization_id=$1 ORDER BY name`,[req.auth!.organizationId])).rows}))));
  for(const method of ['post','patch'] as const) r[method]('/'+route+(method==='patch'?'/:id':''),permit(d.permission),safe(async(req,res)=>{
   const v=(method==='patch'?d.schema.partial():d.schema).parse(req.body),a=req.auth!,id=method==='patch'?uuid.parse(req.params.id):undefined;
   if(!Object.keys(v).length) fail('No changes supplied.',400);
   const row=await withTransaction(async c=>{
    const previous=id?(await c.query(`SELECT * FROM ${d.table} WHERE id=$1 AND organization_id=$2 FOR UPDATE`,[id,a.organizationId])).rows[0]:undefined;
    if(id&&!previous) fail('Record not found.',404);
    const combined:Record<string,unknown>={...previous,...v};
    // PostgreSQL returns numeric columns as text; the schema expects a number.
    if(typeof combined.capacity==='string') combined.capacity=Number(combined.capacity);
    const final=d.schema.parse(Object.fromEntries(Object.keys(d.schema.shape).filter(key=>key in combined).map(key=>[
     key,combined[key] instanceof Date?[combined[key].getFullYear(),String(combined[key].getMonth()+1).padStart(2,'0'),String(combined[key].getDate()).padStart(2,'0')].join('-'):combined[key],
    ])));
    if('start_date' in final && final.start_date && final.end_date && final.end_date<final.start_date) fail('Project end date cannot precede its start date.',400);
    if('project_id' in final && !(await c.query('SELECT id FROM projects WHERE id=$1 AND organization_id=$2',[final.project_id,a.organizationId])).rowCount) fail('Project access denied.',403);
    if('warehouse_type' in final && ((final.warehouse_type==='SITE')!==Boolean('site_id' in final && final.site_id))) fail('SITE warehouses require a site; central and regional warehouses must not have one.',400);
    if('site_id' in final && final.site_id) await site(c,a,String(final.site_id));
    // New links must point to an active record in this company; existing links may stay.
    for(const [key,table,label] of [['department_id','departments','department'],['cost_center_id','cost_centers','cost centre']] as const) {
     const link=(v as Record<string,unknown>)[key];
     if(link && link!==previous?.[key] && !(await c.query(`SELECT id FROM ${table} WHERE id=$1 AND organization_id=$2 AND is_active`,[link,a.organizationId])).rowCount) fail(`Choose an active ${label} in your company.`,400,key);
    }
    const saved=id?await update(c,d.table,id,a.organizationId,v):await insert(c,d.table,{...v,organization_id:a.organizationId});
    await audit(c,a,`${route.replace('-','_').toUpperCase()}_${id?'UPDATED':'CREATED'}`,{id:saved.id,changes:v});return saved;
   });res.status(id?200:201).json(ApiResponse.success({row}));
  }));
 }
 r.get('/audit',safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query(`SELECT l.id,l.event_type,l.module,l.metadata,l.created_at,u.full_name actor FROM system_audit_logs l LEFT JOIN users u ON u.id=l.actor_id WHERE u.organization_id=$1::uuid OR l.metadata->>'organization_id'=$1::text ORDER BY l.created_at DESC LIMIT 1000`,[req.auth!.organizationId])).rows}))));
 r.get('/settings',safe(async(req,res)=>res.json(ApiResponse.success({rows:(await pool.query('SELECT id,name,code,address,settings FROM organizations WHERE id=$1',[req.auth!.organizationId])).rows}))));
 r.patch('/settings/:id',permit('settings.manage'),safe(async(req,res)=>{
  const v=z.object({name:text,address:z.string().max(2000),settings:z.object({adjustments_require_review:z.literal(true)}).optional()}).strict().parse(req.body),a=req.auth!;
  if(req.params.id!==a.organizationId) fail('Organization access denied.',403);
  const row=await withTransaction(async c=>{const u=(await c.query('UPDATE organizations SET name=$1,address=$2 WHERE id=$3 RETURNING id,name,code,address,settings',[v.name,v.address,a.organizationId])).rows[0];await audit(c,a,'ORGANIZATION_UPDATED',{changes:v});return u;});res.json(ApiResponse.success({row}));
 }));
 return r;
}
