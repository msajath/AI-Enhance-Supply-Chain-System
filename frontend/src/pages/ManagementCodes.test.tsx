import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ResourcePage } from './Management';
import { ProjectForm, SiteForm } from './ProjectForm';
import { codeError, resources } from './managementConfig';
import { emptyContext, read, write } from '../services/management';
import { apiClient } from '../services/api';

vi.mock('../services/management', async importOriginal => ({...await importOriginal<typeof import('../services/management')>(),read:vi.fn(),write:vi.fn()}));

// AESCS-44: project and site codes are 1-50 characters after trimming, in every form users reach.
const P1='e0000000-0000-0000-0000-000000000001';
const project={id:'p1',code:'PRJ-1',name:'Harbour',status:'ACTIVE',start_date:null,end_date:null};
const site={id:'s1',project_id:P1,code:'SITE-1',name:'Podium',address:null,status:'ACTIVE'};
const context={...emptyContext,projects:[{id:P1,code:'PRJ-1',name:'Harbour'}]};

describe('codeError',()=>{
 it.each([['A'.repeat(50),undefined],['  '+'A'.repeat(50)+'  ',undefined],['A'.repeat(51),'Project code must be 50 characters or fewer.'],['   ','Project code is required.'],['','Project code is required.']])('%j -> %s',(value,expected)=>expect(codeError('Project code',value)).toBe(expected));
});

describe.each([
 ['admin/projects','Project code',project],
 ['admin/sites','Site code',site],
] as const)('%s editor (sidebar route)',(path,label,row)=>{
 beforeEach(()=>{
  vi.mocked(read).mockReset().mockImplementation(async p=>({rows:p===path?[row]:[]}));
  vi.mocked(write).mockReset().mockResolvedValue(null);
 });
 const editCode=async(value:string)=>{
  render(<MemoryRouter><ResourcePage resource={resources[path]} context={context} onChanged={()=>{}} scope=""/></MemoryRouter>);
  await screen.findByText(row.name);
  fireEvent.click(screen.getByRole('button',{name:'Edit'}));
  fireEvent.change(screen.getByLabelText(new RegExp('^'+label)),{target:{value}});
  fireEvent.click(screen.getByRole('button',{name:'Save record'}));
 };
 it.each([['A'.repeat(51),`${label} must be 50 characters or fewer.`],['   ',`${label} is required.`]])('blocks %j with a field error and sends nothing',async(value,message)=>{
  await editCode(value);
  const input=screen.getByLabelText(new RegExp('^'+label));
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(input).toHaveAttribute('aria-invalid','true');
  expect(input).toHaveAttribute('aria-describedby','field-code-error');
  expect(write).not.toHaveBeenCalled();
 });
 it('saves a 50-character code',async()=>{
  await editCode('B'.repeat(50));
  await waitFor(()=>expect(write).toHaveBeenCalledWith(`${path}/${row.id}`,expect.objectContaining({code:'B'.repeat(50)}),'patch'));
 });
 it('clears the field error once the code is corrected',async()=>{
  await editCode('A'.repeat(51));
  await screen.findByText(`${label} must be 50 characters or fewer.`);
  fireEvent.change(screen.getByLabelText(new RegExp('^'+label)),{target:{value:'OK-1'}});
  expect(screen.queryByText(`${label} must be 50 characters or fewer.`)).not.toBeInTheDocument();
 });
});

describe('standalone project and site forms (/admin/projects/new)',()=>{
 beforeEach(()=>vi.restoreAllMocks());
 it.each(['A'.repeat(51),'   '])('ProjectForm blocks code %j',async value=>{
  const post=vi.spyOn(apiClient,'post');
  render(<ProjectForm/>);
  fireEvent.change(screen.getByLabelText(/project code/i),{target:{value}});
  fireEvent.change(screen.getByLabelText(/project name/i),{target:{value:'Harbour'}});
  fireEvent.click(screen.getByRole('button',{name:/create project/i}));
  expect(await screen.findByText(value.trim()?'Project code must be 50 characters or fewer.':'Project code is required.')).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
 });
 it('SiteForm blocks a 51-character code',async()=>{
  const post=vi.spyOn(apiClient,'post');
  render(<SiteForm projects={[{id:P1,code:'PRJ-1',name:'Harbour',status:'ACTIVE',startDate:null,endDate:null,siteCount:0}]}/>);
  fireEvent.change(screen.getByLabelText(/parent project/i),{target:{value:P1}});
  fireEvent.change(screen.getByLabelText(/site code/i),{target:{value:'S'.repeat(51)}});
  fireEvent.change(screen.getByLabelText(/site name/i),{target:{value:'Podium'}});
  fireEvent.click(screen.getByRole('button',{name:/create site/i}));
  expect(await screen.findByText('Site code must be 50 characters or fewer.')).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
 });
});
