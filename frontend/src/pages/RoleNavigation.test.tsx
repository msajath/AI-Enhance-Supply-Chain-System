import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ResourcePage } from './Management';
import { nav, navigationPermission, resources } from './managementConfig';
import { emptyContext, read, write } from '../services/management';

vi.mock('../services/management', async importOriginal => ({...await importOriginal<typeof import('../services/management')>(),read:vi.fn(),write:vi.fn()}));

describe('role navigation with existing backend contracts',()=>{
 it.each(['management','procurement','logistics','project','site','auditor'])('%s exposes scoped read pages',prefix=>{
  expect(nav[prefix]).toContainEqual({path:`/${prefix}/projects`,label:'Projects'});
  expect(navigationPermission(`/${prefix}/sites`)).toBe('projects.read');
 });
 it('connects admin request review to real pending-state API actions',async()=>{
  vi.mocked(read).mockResolvedValue({rows:[{id:'request-1',full_name:'New User',email:'new@example.test',requested_role:'DRIVER',status:'PENDING'}]});
  vi.mocked(write).mockResolvedValue(null);
  render(<MemoryRouter><ResourcePage resource={resources['admin/requests']} context={emptyContext} onChanged={()=>{}} scope=""/></MemoryRouter>);
  await screen.findByText('New User');
  fireEvent.click(screen.getByRole('button',{name:'Approve'}));
  fireEvent.click(screen.getByRole('button',{name:'Confirm approve'}));
  await waitFor(()=>expect(write).toHaveBeenCalledWith('admin/access-requests/request-1/approve',{}));
 });
 it('links a warehouse to an active cost centre and shows its name',async()=>{
  const warehouse={id:'w1',code:'WH-1',name:'Store',location:'Colombo',capacity:'5',warehouse_type:'CENTRAL',site_id:null,cost_center_id:'c1',is_active:true};
  const centers=[{id:'c1',code:'CC-1',name:'Operations',is_active:true},{id:'c2',code:'CC-2',name:'Finance',is_active:true},{id:'c3',code:'CC-3',name:'Closed',is_active:false}];
  vi.mocked(read).mockImplementation(async path=>({rows:path==='admin/warehouses'?[warehouse]:path==='admin/cost-centers'?centers:[]}));
  vi.mocked(write).mockClear().mockResolvedValue(null);
  render(<MemoryRouter><ResourcePage resource={resources['admin/warehouses']} context={emptyContext} onChanged={()=>{}} scope=""/></MemoryRouter>);
  await screen.findByText('Operations');
  fireEvent.click(screen.getByRole('button',{name:'Edit'}));
  expect(screen.queryByRole('option',{name:'Closed'})).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Cost centre'),{target:{value:'c2'}});
  fireEvent.click(screen.getByRole('button',{name:'Save record'}));
  await waitFor(()=>expect(write).toHaveBeenCalledWith('admin/warehouses/w1',expect.objectContaining({cost_center_id:'c2',capacity:5}),'patch'));
 });
 it.each(['/admin/materials','/warehouse/materials'])('%s needs catalog.read, which admins and warehouse managers hold (D-5)',path=>expect(navigationPermission(path)).toBe('catalog.read'));
 // AESCS-49: the catalog link appears exactly for the roles whose backend policy holds catalog.read.
 it.each(['admin','warehouse','management','procurement','project','site'])('%s menu lists the Materials Catalog',prefix=>{
  expect(nav[prefix]).toContainEqual({path:`/${prefix}/materials`,label:'Materials Catalog'});
  expect(navigationPermission(`/${prefix}/materials`)).toBe('catalog.read');
 });
 it.each(['fleet','logistics','finance','driver','supplier','auditor'])('%s menu has no Materials Catalog',prefix=>expect(nav[prefix].some(item=>item.path.endsWith('/materials'))).toBe(false));
 it('lists cost centres in the admin menu',()=>expect(nav.admin).toContainEqual({path:'/admin/cost-centers',label:'Cost centres'}));
});
