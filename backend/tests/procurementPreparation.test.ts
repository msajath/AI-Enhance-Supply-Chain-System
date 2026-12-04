import { describe,it,expect,vi } from 'vitest';
vi.mock('../src/config/database',()=>({pool:{query:vi.fn()}}));
import { assignedLegacyApprovals,assertIndependentPending,scope } from '../src/modules/procurement/shared';
import { assertProcurementTestIdentity,assertProcurementTestSettings } from './helpers/procurementDatabaseGuard';
import type { AuthContext } from '../src/middleware/authenticate';

describe('database-free procurement preparation',()=>{
 const settings={NODE_ENV:'test',PROCUREMENT_INTEGRATION:'1',PROCUREMENT_INTEGRATION_APPROVED:'YES_DISPOSABLE_DATABASE',DB_NAME:'qorvenz_procurement_test'};
 it.each(['qorvenz_db','qorvenz_verification_test','postgres',''])('refuses target %s before connecting',name=>{
  expect(()=>assertProcurementTestSettings({...settings,DB_NAME:name},name)).toThrow();
 });
 it('requires separate execution approval',()=>{
  expect(()=>assertProcurementTestSettings({...settings,PROCUREMENT_INTEGRATION_APPROVED:undefined},settings.DB_NAME)).toThrow();
  expect(()=>assertProcurementTestSettings(settings,settings.DB_NAME)).not.toThrow();
 });
 it('verifies the actual connected identity with SELECT only',async()=>{
  const query=vi.fn(async()=>({rows:[{database_name:'qorvenz_verification_test'}]}));
  await expect(assertProcurementTestIdentity({query})).rejects.toThrow();
  expect(query).toHaveBeenCalledTimes(1);expect(query).toHaveBeenCalledWith('SELECT current_database() AS database_name');
 });
 it('preserves site grants for requisitions and orders',()=>{
  expect(scope('r')).toContain('user_site_access');
  expect(scope('po')).toContain('user_site_access');
  expect(scope('po')).toContain('sq.id=po.quotation_id');
 });
 it('does not switch legacy behavior merely because a table was added',()=>{
  vi.stubEnv('PROCUREMENT_LEGACY_APPROVAL_MODE','legacy');expect(assignedLegacyApprovals()).toBe(false);
  vi.stubEnv('PROCUREMENT_LEGACY_APPROVAL_MODE','assigned');expect(assignedLegacyApprovals()).toBe(true);
  vi.stubEnv('PROCUREMENT_LEGACY_APPROVAL_MODE','bad');expect(()=>assignedLegacyApprovals()).toThrow();vi.unstubAllEnvs();
 });
 it('shares independent pending reviewer checks without writing history',()=>{
  const a={userId:'reviewer'} as AuthContext;
  const pending={approver_id:'reviewer',requester_id:'requester',status:'PENDING',document_status:'SUBMITTED'};
  expect(()=>assertIndependentPending(a,pending)).not.toThrow();
  expect(()=>assertIndependentPending(a,{...pending,requester_id:'reviewer'})).toThrow();
  expect(()=>assertIndependentPending(a,{...pending,approver_id:'other'})).toThrow();
  expect(()=>assertIndependentPending(a,{...pending,status:'APPROVED'})).toThrow();
 });
});
