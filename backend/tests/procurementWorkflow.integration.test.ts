/** WRITE-ENABLED: prepared only. Never creates/resets databases or runs migrations. */
import { randomUUID } from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import session from 'express-session';
import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';
import { createApp } from '../src/app';
import { assertProcurementTestSettings,assertProcurementTestIdentity } from './helpers/procurementDatabaseGuard';

describe.skipIf(process.env.PROCUREMENT_INTEGRATION !== '1')('prepared procurement 007 + 008 acceptance',()=>{
 if(process.env.PROCUREMENT_INTEGRATION === '1') assertProcurementTestSettings(process.env,env.DB_NAME);
 const app=createApp(new session.MemoryStore());
 const org=randomUUID(),project=randomUUID(),site=randomUUID(),hidden=randomUUID(),material=randomUUID();
 const users={admin:randomUUID(),buyer:randomUUID(),reviewer:randomUUID(),supplier:randomUUID(),outsider:randomUUID()};
 const base='/api/v1/procurement';
 const future='2099-01-01';
 let supplierId:string,pr:string,approval:string,rfq:string,line:string,quote:string,order:string,orderApproval:string;
 function call(actor:keyof typeof users,method:'get'|'post'|'put',path:string,body?:object){
  const token=jwt.sign({sub:users[actor]},env.JWT_SECRET,{issuer:env.JWT_ISSUER,audience:env.JWT_AUDIENCE,expiresIn:'5m'});
  const test=request(app)[method](base+path).set('Authorization','Bearer '+token);
  return body===undefined?test:test.send(body);
 }
 beforeAll(async()=>{
  assertProcurementTestSettings(process.env,env.DB_NAME);
  await assertProcurementTestIdentity(pool);
  // Assert prepared schema before inserting any fixtures. No migration execution here.
  const ready=await pool.query("SELECT to_regclass('public.approval_requests') ready");
  if(!ready.rows[0]?.ready) throw new Error('Separately approve and apply 007 + 008 to the disposable database first.');
  await pool.query('INSERT INTO organizations(id,code,name) VALUES($1,$2,$3)',[org,org,'Prepared acceptance']);
  for(const [key,role] of Object.entries({admin:'ADMIN',buyer:'PROCUREMENT_OFFICER',reviewer:'SUPPLY_CHAIN_MANAGER',supplier:'SUPPLIER_USER',outsider:'PROCUREMENT_OFFICER'})){
   const id=users[key as keyof typeof users];
   await pool.query('INSERT INTO users(id,organization_id,email,full_name,role,password_hash) VALUES($1,$2,$3,$4,$5,$6)',[id,org,id+'@example.test',key,role,'not-a-login-password']);
  }
  await pool.query("INSERT INTO projects(id,organization_id,code,name,status) VALUES($1,$2,'P','Project','ACTIVE')",[project,org]);
  for(const id of [site,hidden])await pool.query("INSERT INTO sites(id,organization_id,project_id,code,name) VALUES($1,$2,$3,$4,'Site')",[id,org,project,id]);
  for(const user of [users.buyer,users.reviewer,users.outsider])await pool.query('INSERT INTO user_project_access(user_id,project_id,organization_id) VALUES($1,$2,$3)',[user,project,org]);
  for(const user of [users.buyer,users.reviewer])await pool.query('INSERT INTO user_site_access(user_id,site_id,organization_id) VALUES($1,$2,$3)',[user,site,org]);
  await pool.query("INSERT INTO material_categories VALUES($1,'Test')",[org]);
  await pool.query("INSERT INTO catalog_units VALUES($1,'units','count')",[org]);
  await pool.query("INSERT INTO materials(id,organization_id,code,name,unit,category) VALUES($1,$2,'M','Material','units','Test')",[material,org]);
 });
 afterAll(async()=>{await pool.end();}); // No destructive cleanup: fixture IDs are unique per run.
 it('creates a supplier company and explicitly links its separate login',async()=>{
  const response=await call('buyer','post','/suppliers',{code:'S',name:'Supplier',contact_person:'Contact',email:'company@example.test',phone:'0771234567'});
  expect(response.status).toBe(201);supplierId=response.body.data.row.id;
  expect(response.body.data.row.status).toBe('PENDING');
  expect((await call('reviewer','post',`/suppliers/${supplierId}/approve`,{})).status).toBe(200);
  expect(supplierId).not.toBe(users.supplier);
  expect((await call('supplier','get','/supplier/rfqs')).status).toBe(403);
  expect((await call('admin','put',`/suppliers/${supplierId}/users/${users.supplier}`,{})).status).toBe(200);
 });
 it('configures independent policy versions and submits a workspace requisition',async()=>{
  for(const kind of ['REQUISITION','PURCHASE_ORDER'])expect((await call('admin','put','/approval-policies',{project_id:project,approver_id:users.reviewer,kind,max_amount:1000})).status).toBe(200);
  const response=await call('buyer','post','/requisitions',{project_id:project,site_id:site,required_by_date:future,items:[{material_id:material,quantity:2,estimated_unit_price:10}]});
  expect(response.status).toBe(201);pr=response.body.data.row.id;
  expect(response.body.data.row.status).toBe('PENDING_APPROVAL');
  expect((await pool.query('SELECT status FROM requisitions WHERE id=$1',[pr])).rows[0].status).toBe('SUBMITTED');
  const queue=await call('reviewer','get','/approvals/queue');approval=queue.body.data.rows.find((r:{requisition_id:string})=>r.requisition_id===pr).id;
 });
 it('denies a project member without the site grant in both read contracts',async()=>{
  expect((await call('outsider','get','/requisitions')).body.data).toEqual([]);
  expect((await call('outsider','get','/requisitions?view=workspace')).body.data.rows).toEqual([]);
  expect((await call('outsider','post','/requisitions',{project_id:project,site_id:hidden,items:[{material_id:material,quantity:1,estimated_unit_price:10}]})).status).toBe(403);
 });
 it('decides only once and retains immutable history',async()=>{
  expect((await call('buyer','post',`/approvals/${approval}/approve`,{})).status).toBe(403);
  expect((await call('reviewer','post',`/approvals/${approval}/reject`,{})).status).toBe(400);
  expect((await call('reviewer','post',`/approvals/${approval}/approve`,{comments:'Reviewed'})).status).toBe(200);
  expect((await call('reviewer','post',`/approvals/${approval}/approve`,{})).status).toBe(409);
  const history=await call('buyer','get',`/requisitions/${pr}/history`);expect(history.body.data).toHaveLength(1);
  await expect(pool.query('DELETE FROM requisition_decisions WHERE requisition_id=$1',[pr])).rejects.toThrow();
 });
 it('creates an RFQ and rejects an incomplete quotation before accepting exact lines',async()=>{
  const response=await call('buyer','post','/rfqs',{requisition_id:pr,due_date:future,supplier_ids:[supplierId]});
  expect(response.status).toBe(201);rfq=response.body.data.row.id;
  const invitations=await call('supplier','get','/supplier/rfqs');line=invitations.body.data.rows[0].items[0].id;
  const input={rfq_id:rfq,valid_until:future,lead_time_days:2,items:[{requisition_item_id:line,quantity:1,unit_price:9}]};
  expect((await call('supplier','post','/supplier/quotations',input)).status).toBe(400);
  const quoted=await call('supplier','post','/supplier/quotations',{...input,items:[{requisition_item_id:line,quantity:2,unit_price:9}]});
  expect(quoted.status).toBe(201);quote=quoted.body.data.row.id;
  expect((await call('buyer','get',`/suppliers/${supplierId}/pricing-history`)).body.data.rows).toHaveLength(1);
 });
 it('serializes concurrent orders and publishes only the approved order to the supplier',async()=>{
  const responses=await Promise.all(['A','B'].map(reference_no=>call('buyer','post','/purchase-orders',{quotation_id:quote,reference_no})));
  expect(responses.map(r=>r.status).sort()).toEqual([201,409]);order=responses.find(r=>r.status===201)!.body.data.row.id;
  expect((await call('supplier','get','/supplier/purchase-orders')).body.data.rows).toEqual([]);
  const queue=await call('reviewer','get','/purchase-order-approvals/queue');orderApproval=queue.body.data.rows[0].id;
  expect((await call('reviewer','post',`/purchase-order-approvals/${orderApproval}/approve`,{})).status).toBe(200);
  expect((await call('supplier','get','/supplier/purchase-orders')).body.data.rows[0].id).toBe(order);
 });
 it('preserves the undated legacy draft response and submit/decision/history contracts',async()=>{
  if((process.env.PROCUREMENT_LEGACY_APPROVAL_MODE??'legacy')!=='legacy')throw new Error('Run legacy acceptance with legacy mode explicitly selected.');
  expect((await call('admin','post','/approval-policies',{max_amount:1000})).status).toBe(201);
  const draft=await call('buyer','post','/requisitions',{project_id:project,site_id:site,items:[{material_id:material,quantity:1,estimated_unit_price:10}]});
  expect(draft.status).toBe(201);expect(draft.body.data.status).toBe('DRAFT');expect(draft.body.data.row).toBeUndefined();
  const id=draft.body.data.id;
  expect((await call('buyer','post',`/requisitions/${id}/submit`,{})).status).toBe(200);
  expect((await call('reviewer','post',`/requisitions/${id}/decisions`,{decision:'APPROVED',reason:'Legacy reviewed'})).status).toBe(201);
  expect((await call('buyer','get',`/requisitions/${id}/history`)).body.data).toHaveLength(1);
 });
});
