import {beforeEach,afterEach,describe,it,expect,vi,type Mock} from 'vitest';
import express from 'express';
import request from 'supertest';
vi.mock('../src/config/database',()=>({pool:{query:vi.fn()},withTransaction:vi.fn()}));
import {pool,withTransaction} from '../src/config/database';
import {createProcurementRouter} from '../src/routes/procurement.routes';
import {requisitionRouter} from '../src/routes/requisitions.routes';
const query=pool.query as unknown as Mock<(sql:string, values?:unknown[])=>Promise<ReturnType<typeof result>>>;
const tx=vi.mocked(withTransaction);
const id='a0000000-0000-4000-8000-000000000001';
const result=(rows:object[])=>({rows,rowCount:rows.length,command:'SELECT',oid:0,fields:[]});
const app=()=>{
 const a=express();a.use(express.json());a.use((req,_res,next)=>{req.auth={userId:id,organizationId:id,email:'test@example.test',role:'PROCUREMENT_OFFICER'};next();});
 a.use('/procurement',createProcurementRouter());a.use('/procurement',requisitionRouter);return a;
};
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('PROCUREMENT_LEGACY_APPROVAL_MODE','legacy');tx.mockImplementation(async fn=>fn({query} as never));});
afterEach(()=>vi.unstubAllEnvs());
describe('actual dual-router dispatch with in-memory SQL only',()=>{
 it('preserves the plain array and workspace rows contracts',async()=>{
  query.mockResolvedValue(result([]));
  expect((await request(app()).get('/procurement/requisitions')).body.data).toEqual([]);
  expect((await request(app()).get('/procurement/requisitions?view=workspace')).body.data).toEqual({rows:[]});
  expect(query.mock.calls.every(([sql])=>String(sql).includes('user_site_access'))).toBe(true);
 });
 it('keeps undated drafts in the teammate route',async()=>{
  query.mockImplementation(async(sql)=>{
   if(String(sql).startsWith('SELECT s.*'))return result([{id,project_id:id,status:'ACTIVE'}]);
   if(String(sql).startsWith('SELECT p.*'))return result([{id,status:'ACTIVE'}]);
   if(String(sql).startsWith('INSERT INTO requisitions'))return result([{id,status:'DRAFT'}]);
   return result([]);
  });
  const response=await request(app()).post('/procurement/requisitions').send({project_id:id,site_id:id,items:[{material_id:id,quantity:1,estimated_unit_price:10}]});
  expect(response.status).toBe(201);expect(response.body.data.status).toBe('DRAFT');expect(response.body.data.row).toBeUndefined();
  expect(query.mock.calls.some(([sql])=>String(sql).includes('approval_requests'))).toBe(false);
 });
 it('does not turn on assigned submissions when legacy mode is selected',async()=>{
  query.mockResolvedValue(result([{id,status:'SUBMITTED',project_id:id,site_id:id}]));
  expect((await request(app()).post('/procurement/requisitions/'+id+'/submit').send({})).status).toBe(200);
  expect(query.mock.calls.some(([sql])=>String(sql).includes('to_regclass')||String(sql).includes('approval_requests'))).toBe(false);
 });
 it('requires an actual configured policy after explicit assigned cutover',async()=>{
  vi.stubEnv('PROCUREMENT_LEGACY_APPROVAL_MODE','assigned');
  query.mockResolvedValueOnce(result([{id,status:'SUBMITTED',project_id:id,site_id:id}])).mockResolvedValue(result([]));
  expect((await request(app()).post('/procurement/requisitions/'+id+'/submit').send({})).status).toBe(409);
  expect(query.mock.calls.some(([sql])=>String(sql).startsWith('INSERT INTO approval_requests'))).toBe(false);
 });
});
