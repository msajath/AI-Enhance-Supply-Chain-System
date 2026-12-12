import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';
import { PERMISSIONS } from '../src/auth/permissions';
import { date } from '../src/modules/management/shared';

const id='e0000000-0000-0000-0000-000000000001',org='a0000000-0000-0000-0000-000000000001';
const user={id:'b0000000-0000-0000-0000-000000000001',organization_id:org,role:'ADMIN',email:'admin@example.test',is_active:true,auth_version:0};
const stored={id,organization_id:org,code:'P1',name:'Project',status:'ACTIVE',start_date:'2026-01-01',end_date:'2026-12-31'};
const result=(rows:unknown[]=[])=>({rows,rowCount:rows.length,command:'SELECT',oid:0,fields:[]});
const tx=vi.fn(),release=vi.fn();
beforeEach(()=>{
 vi.spyOn(pool,'query').mockResolvedValue(result([user]));
 vi.spyOn(pool,'connect').mockResolvedValue({query:tx,release} as never);
 tx.mockReset(); tx.mockImplementation(async(sql:string)=>result(sql.startsWith('SELECT * FROM projects')?[stored]:sql.startsWith('SELECT * FROM sites')?[{id,organization_id:org,project_id:id,code:'S1',name:'Site',status:'ACTIVE',address:null}]:sql.startsWith('UPDATE')?[{...stored,name:'Renamed'}]:sql.startsWith('SELECT id FROM projects')?[{id}]:[]));
});
const token=()=>jwt.sign({sub:user.id,av:0},env.JWT_SECRET,{algorithm:'HS256',issuer:env.JWT_ISSUER,audience:env.JWT_AUDIENCE,expiresIn:'1m'});
const patch=(route:string,body:unknown)=>request(createApp(new session.MemoryStore())).patch('/api/v1/admin/'+route+'/'+id).auth(token(),{type:'bearer'}).send(body as object);

describe('strict calendar dates',()=>{
 it.each(['2026-02-30','2026-04-31','2027-02-29','2026-13-01','1900-02-29','0000-01-01','2026-2-01'])('rejects %s',v=>expect(date.safeParse(v).success).toBe(false));
 it.each(['2028-02-29','2026-12-31','2000-02-29'])('accepts %s',v=>expect(date.safeParse(v).success).toBe(true));
});
describe('validated partial master-data updates',()=>{
 it.each([{name:'Renamed'},{status:'ON_HOLD'},{end_date:'2027-01-01'},stored])('accepts project partial/full input %j',async body=>{
  const {id:_id,organization_id:_org,...payload}=body as typeof stored;
  expect((await patch('projects',payload)).status).toBe(200);
  expect(tx.mock.calls.some(([sql])=>String(sql).includes('FOR UPDATE'))).toBe(true);
 });
 it('rejects final ordering using the stored other date, and rolls back',async()=>{
  expect((await patch('projects',{end_date:'2025-12-31'})).status).toBe(400);
  expect(tx.mock.calls.some(([sql])=>String(sql).startsWith('UPDATE'))).toBe(false);
  expect(tx.mock.calls.some(([sql])=>sql==='ROLLBACK')).toBe(true);
 });
 it('allows an explicitly cleared nullable date',async()=>expect((await patch('projects',{end_date:null})).status).toBe(200));
 it('accepts stored PostgreSQL Date values',async()=>{
  tx.mockImplementation(async(sql:string)=>result(sql.startsWith('SELECT * FROM projects')?[{...stored,start_date:new Date('2026-01-01T00:00:00Z')}]:sql.startsWith('UPDATE')?[stored]:[]));
  expect((await patch('projects',{name:'Renamed'})).status).toBe(200);
 });
 it('accepts partial site details',async()=>expect((await patch('sites',{address:'New site address'})).status).toBe(200));
 it.each([{}, {unexpected:'value'}, {start_date:'2026-02-30'}])('rejects invalid input %j',async body=>expect((await patch('projects',body)).status).toBe(400));
 it('retains create validation',async()=>{
  expect((await request(createApp(new session.MemoryStore())).post('/api/v1/admin/projects').auth(token(),{type:'bearer'}).send({name:'Only a name'})).status).toBe(400);
 });
 it('denies an ordinary user before opening a transaction',async()=>{
  vi.mocked(pool.query).mockResolvedValue(result([{...user,role:'WAREHOUSE_MANAGER'}]));
  expect((await patch('projects',{name:'Renamed'})).status).toBe(403);
  expect(tx).not.toHaveBeenCalled();
 });
});
describe('AESCS-44 project and site codes are 1-50 characters after trimming',()=>{
 const post=(route:string,body:object)=>request(createApp(new session.MemoryStore())).post('/api/v1/admin/'+route).auth(token(),{type:'bearer'}).send(body);
 const project={code:'P'.repeat(50),name:'Project',status:'ACTIVE'};
 const site={project_id:id,code:'S'.repeat(50),name:'Site',status:'ACTIVE'};
 const wrote=()=>tx.mock.calls.some(([sql])=>/^(INSERT|UPDATE)/.test(String(sql)));
 beforeEach(()=>{
  const base=tx.getMockImplementation()!;
  tx.mockImplementation(async(sql:string,params?:unknown[])=>sql.startsWith('INSERT INTO projects')||sql.startsWith('INSERT INTO sites')?result([{id}]):base(sql,params));
 });
 it.each([['projects',project],['sites',site]] as const)('accepts a 50-character %s code on create and edit',async(route,body)=>{
  expect((await post(route,body)).status).toBe(201);
  expect((await patch(route,{code:body.code})).status).toBe(200);
 });
 it.each([['projects',project],['sites',site]] as const)('rejects a 51-character or blank %s code before any write',async(route,body)=>{
  for(const bad of ['X'.repeat(51),'   ',' '+'X'.repeat(51)+' ']) {
   for(const response of [await post(route,{...body,code:bad}),await patch(route,{code:bad})]) {
    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('INVALID_INPUT');
    expect(response.body.error.details.map((d:{field:string})=>d.field)).toContain('code');
   }
  }
  expect(tx).not.toHaveBeenCalled();
  expect(wrote()).toBe(false);
 });
 it('trims surrounding whitespace before storing',async()=>{
  expect((await post('projects',{...project,code:'  P-44  '})).status).toBe(201);
  expect(tx.mock.calls.find(([sql])=>String(sql).startsWith('INSERT INTO projects'))![1]).toContain('P-44');
 });
 it.each([['projects',{name:'Renamed'}],['sites',{name:'Renamed site'}]] as const)('a %s PATCH without a code still works',async(route,body)=>{
  expect((await patch(route,body)).status).toBe(200);
 });
});
describe('AESCS-36 user role administration',()=>{
 const other={id,organization_id:org,role:'WAREHOUSE_MANAGER',is_active:true};
 const stored36=(target:object,admins=2)=>tx.mockImplementation(async(sql:string)=>result(
  sql.startsWith('SELECT id,role,is_active FROM users')?[target]:sql.startsWith('SELECT count')?[{n:admins}]:sql.startsWith('UPDATE users SET')?[{...target,password_hash:'secret'}]:[]));
 const wrote=()=>tx.mock.calls.some(([sql])=>String(sql).startsWith('UPDATE'));
 it('needs users.deactivate to switch an account off',async()=>{
  stored36(other);
  const original=PERMISSIONS.ADMIN;
  PERMISSIONS.ADMIN=original.filter(p=>p!=='users.deactivate');
  try {
   expect((await patch('users',{is_active:false})).status).toBe(403);
   expect(wrote()).toBe(false);
   expect((await patch('users',{role:'AUDITOR'})).status).toBe(200);
  } finally { PERMISSIONS.ADMIN=original; }
 });
 it('lets an administrator deactivate another account',async()=>{
  stored36(other);
  expect((await patch('users',{is_active:false})).status).toBe(200);
 });
 it('changes a role, revokes sessions, records an audit event and hides the password hash',async()=>{
  stored36(other);
  const response=await patch('users',{role:'AUDITOR'});
  expect(response.status).toBe(200);
  expect(response.body.data.row.password_hash).toBeUndefined();
  expect(tx.mock.calls.some(([sql])=>String(sql).includes('auth_version=auth_version+1'))).toBe(true);
  expect(tx.mock.calls.some(([sql,params])=>String(sql).includes('system_audit_logs')&&params.includes('USER_UPDATED'))).toBe(true);
  // A role change must never silently reactivate an account.
  expect(tx.mock.calls.some(([sql])=>String(sql).startsWith('UPDATE users SET')&&String(sql).includes('is_active'))).toBe(false);
 });
 it('keeps the last active administrator',async()=>{
  stored36({...other,role:'ADMIN'},1);
  expect((await patch('users',{role:'AUDITOR'})).status).toBe(409);
  expect((await patch('users',{is_active:false})).status).toBe(409);
  expect(wrote()).toBe(false);
 });
 it('stops administrators changing their own role or deactivating themselves',async()=>{
  stored36({...user});
  for(const body of [{role:'AUDITOR'},{is_active:false}]) {
   const response=await request(createApp(new session.MemoryStore())).patch('/api/v1/admin/users/'+user.id).auth(token(),{type:'bearer'}).send(body);
   expect(response.status).toBe(409);
  }
  expect(wrote()).toBe(false);
 });
 it('rejects a role that does not exist',async()=>expect((await patch('users',{role:'SUPER_ADMIN'})).status).toBe(400));
});
describe('AESCS-43 company and department administration',()=>{
 const department={id,organization_id:org,code:'LOG',name:'Logistics',is_active:true};
 const send=(method:'post'|'patch',path:string,body:object)=>request(createApp(new session.MemoryStore()))[method]('/api/v1/admin/'+path).auth(token(),{type:'bearer'}).send(body);
 const input={code:'LOG',name:'Logistics',is_active:true};
 beforeEach(()=>{tx.mockImplementation(async(sql:string)=>result(/^(SELECT \* FROM departments|INSERT INTO departments|UPDATE departments)/.test(sql)?[department]:sql.startsWith('UPDATE organizations')?[{id:org,name:'Renamed'}]:[]));});
 it('creates a department in the caller company and records an audit event',async()=>{
  expect((await send('post','departments',input)).status).toBe(201);
  const insert=tx.mock.calls.find(([sql])=>String(sql).startsWith('INSERT INTO departments'))!;
  expect(insert[1]).toContain(org);
  expect(tx.mock.calls.some(([sql,params])=>String(sql).includes('system_audit_logs')&&params.includes('DEPARTMENTS_CREATED'))).toBe(true);
 });
 it('deactivates a department',async()=>{
  expect((await patch('departments',{is_active:false})).status).toBe(200);
  expect(tx.mock.calls.find(([sql])=>String(sql).startsWith('UPDATE departments'))![1]).toEqual([id,org,false]);
 });
 it('rejects a duplicate department code',async()=>{
  tx.mockImplementation(async(sql:string)=>{if(sql.startsWith('INSERT INTO departments'))throw Object.assign(new Error('duplicate'),{code:'23505'});return result();});
  expect((await send('post','departments',input)).status).toBe(409);
 });
 it.each([{...input,code:' '},{...input,code:'X'.repeat(51)},{...input,organization_id:id},{code:'LOG'}])('rejects invalid department %j',async body=>expect((await send('post','departments',body)).status).toBe(400));
 it('returns 404 for a department outside the company',async()=>{
  tx.mockResolvedValue(result());
  expect((await patch('departments',{name:'Hidden'})).status).toBe(404);
 });
 it('edits only the caller company',async()=>{
  const body={name:'Renamed',address:'Colombo'};
  expect((await send('patch','settings/'+id,body)).status).toBe(403);
  expect(tx).not.toHaveBeenCalled();
  expect((await send('patch','settings/'+org,body)).status).toBe(200);
 });
 it('denies other roles',async()=>{
  vi.mocked(pool.query).mockResolvedValue(result([{...user,role:'WAREHOUSE_MANAGER'}]));
  expect((await send('post','departments',input)).status).toBe(403);
  expect((await send('patch','settings/'+org,{name:'x',address:'y'})).status).toBe(403);
  expect(tx).not.toHaveBeenCalled();
 });
});
describe('AESCS-47 cost centres and warehouses',()=>{
 const send=(method:'post'|'patch',path:string,body:object)=>request(createApp(new session.MemoryStore()))[method]('/api/v1/admin/'+path).auth(token(),{type:'bearer'}).send(body);
 const center={id,organization_id:org,code:'CC-1',name:'Operations',department_id:null,is_active:true};
 // PostgreSQL returns numeric columns such as capacity as text.
 const store={id,organization_id:org,code:'WH-1',name:'Store',location:'Colombo',capacity:'50.00',warehouse_type:'CENTRAL',site_id:null,cost_center_id:null as string|null,is_active:true};
 const input={code:'CC-1',name:'Operations',is_active:true};
 const database=(linkActive:boolean,warehouse=store)=>{tx.mockImplementation(async(sql:string)=>result(
  /^(SELECT \* FROM|INSERT INTO|UPDATE) cost_centers/.test(sql)?[center]:/^(SELECT \* FROM|INSERT INTO|UPDATE) warehouses/.test(sql)?[warehouse]:/^SELECT id FROM (departments|cost_centers)/.test(sql)&&linkActive?[{id}]:[]));};
 const wrote=()=>tx.mock.calls.some(([sql])=>/^(INSERT INTO (cost_centers|warehouses)|UPDATE)/.test(String(sql)));
 beforeEach(()=>{database(true);});
 it('creates a cost centre in the caller company and records an audit event',async()=>{
  expect((await send('post','cost-centers',{...input,department_id:id})).status).toBe(201);
  expect(tx.mock.calls.find(([sql])=>String(sql).startsWith('INSERT INTO cost_centers'))![1]).toContain(org);
  expect(tx.mock.calls.some(([sql,params])=>String(sql).includes('system_audit_logs')&&params.includes('COST_CENTERS_CREATED'))).toBe(true);
 });
 it('deactivates a cost centre',async()=>expect((await patch('cost-centers',{is_active:false})).status).toBe(200));
 it('rejects a duplicate cost centre code',async()=>{
  tx.mockImplementation(async(sql:string)=>{if(sql.startsWith('INSERT INTO cost_centers'))throw Object.assign(new Error('duplicate'),{code:'23505'});return result();});
  expect((await send('post','cost-centers',input)).status).toBe(409);
 });
 it.each([{...input,code:' '},{...input,code:'X'.repeat(51)},{...input,department_id:'bad'},{...input,organization_id:id}])('rejects invalid cost centre %j',async body=>expect((await send('post','cost-centers',body)).status).toBe(400));
 it('changes only a warehouse name',async()=>expect((await patch('warehouses',{name:'Renamed'})).status).toBe(200));
 it('links a warehouse to an active cost centre',async()=>expect((await patch('warehouses',{cost_center_id:id})).status).toBe(200));
 it('refuses a new link to an inactive or unknown record',async()=>{
  database(false);
  expect((await patch('warehouses',{cost_center_id:id})).status).toBe(400);
  expect((await send('post','cost-centers',{...input,department_id:id})).status).toBe(400);
  expect(wrote()).toBe(false);
 });
 it('keeps or clears an existing link whose cost centre is now inactive',async()=>{
  database(false,{...store,cost_center_id:id});
  expect((await patch('warehouses',{name:'Renamed',cost_center_id:id})).status).toBe(200);
  expect((await patch('warehouses',{cost_center_id:null})).status).toBe(200);
 });
 it('denies other roles',async()=>{
  vi.mocked(pool.query).mockResolvedValue(result([{...user,role:'PROCUREMENT_OFFICER'}]));
  expect((await send('post','cost-centers',input)).status).toBe(403);
  expect(tx).not.toHaveBeenCalled();
 });
});
