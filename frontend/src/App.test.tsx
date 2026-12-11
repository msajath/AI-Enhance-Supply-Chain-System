import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import App from './App';
import { apiClient } from './services/api';
import { loginErrorMessage } from './services/auth';
import { roleCatalog } from './services/roles';
import { expireSession, endSession, onSessionExpired } from './services/session';

const user = { id: 'u1', email: 'member@example.com', full_name: 'Test Member', role: 'Fleet manager' };
const post = vi.spyOn(apiClient, 'post');
const realGet = apiClient.get.bind(apiClient);
const get = vi.spyOn(apiClient, 'get');
async function renderLogin() { render(<App/>); await screen.findByRole('heading', { name: 'Sign in to your workspace' }); }
const failure = (status?: number, code?: string) => new AxiosError('private database details', code, undefined, undefined,
  status ? { status, data: { error: 'account exists' }, statusText: '', headers: new AxiosHeaders(), config: { headers: new AxiosHeaders() } } : undefined);
const otherData=(url:string)=>url.endsWith('/context')?{projects:[],sites:[],warehouses:[],organization:{id:'org',name:'Test organization'},permissions:[]}:url.endsWith('/dashboard')?{cards:[],activity:[],alerts:[]}:{rows:[]};
function restored() { get.mockImplementation(async url=>({data:{success:true,data:String(url).includes('/auth/')?{user}:otherData(String(url))}})); }
beforeEach(() => { endSession(); window.history.replaceState({},'', '/login'); post.mockReset();get.mockImplementation(async url=>{if(String(url).includes('/auth/'))throw failure(401);return {data:{success:true,data:otherData(String(url))}};}); localStorage.clear(); });
async function fill() {
  const keyboard = userEvent.setup();
  await keyboard.type(screen.getByLabelText('Email or username'), 'member@example.com');
  await keyboard.type(screen.getByLabelText('Password'), 'entered-secret');
  return keyboard;
}
function submit() { fireEvent.submit(screen.getByRole('button', { name: 'Sign in' }).closest('form')!); }
describe('login', () => {
  it('lists every role and sends the selected portal for backend verification', async () => {
    post.mockResolvedValue({ data: { success: true, data: { user } } });
    await renderLogin();
    const selector = screen.getByRole('combobox', { name: 'Workspace role' });
    expect(Array.from((selector as HTMLSelectElement).options).map(option => option.value)).toEqual(['', ...roleCatalog.map(role => role.code)]);
    await userEvent.selectOptions(selector, 'FLEET_MANAGER');
    await fill(); submit();
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening), Test/ });
    expect(post).toHaveBeenCalledWith('/api/v1/auth/login', { identifier: user.email, password: 'entered-secret', role: 'FLEET_MANAGER' }, { withCredentials: true });
  });
  it('renders branding and accessible fields without demo credentials or role assignment', async () => {
    await renderLogin();
    expect(screen.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
    expect(screen.getByLabelText('Email or username')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Email or username')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.queryByText('Use demo login')).not.toBeInTheDocument();
    expect(screen.queryByText(/Good (morning|afternoon|evening),/)).not.toBeInTheDocument();
  });
  it('validates empty fields and focuses the email', async () => {
    await renderLogin(); submit();
    expect(screen.getByText('Email or username is required.')).toBeVisible();
    expect(screen.getByText('Password is required.')).toBeVisible();
    expect(screen.getByLabelText('Email or username')).toHaveFocus();
    expect(post).not.toHaveBeenCalled();
  });
  it.each(['a b', 'name@invalid', 'ab'])('validates the identifier %j before calling the API', async value => {
    await renderLogin(); await userEvent.type(screen.getByLabelText('Email or username'), value); submit();
    expect(screen.getByText('Enter a valid email or username.')).toBeVisible(); expect(post).not.toHaveBeenCalled();
  });
  it('signs in with a username, sent lower-case as the identifier', async () => {
    post.mockResolvedValue({ data: { success: true, data: { user } } });
    await renderLogin();
    await userEvent.type(screen.getByLabelText('Email or username'), 'Site.Lead');
    await userEvent.type(screen.getByLabelText('Password'), 'entered-secret'); submit();
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening), Test/ });
    expect(post).toHaveBeenCalledWith('/api/v1/auth/login', { identifier: 'site.lead', password: 'entered-secret' }, { withCredentials: true });
  });
  it('sends credentials and renders the existing dashboard with the server role and name', async () => {
    post.mockResolvedValue({ data: { success: true, data: { user } } });
    await renderLogin(); await fill(); submit();
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening), Test/ });
    expect(post).toHaveBeenCalledWith('/api/v1/auth/login', { identifier: user.email, password: 'entered-secret' }, { withCredentials: true });
    expect(screen.queryByRole('button', { name: 'Team' })).not.toBeInTheDocument();
    expect(localStorage.getItem('token')).toBeNull();
  });
  it.each([401, 403])('hides backend details for status %s', async status => {
    post.mockRejectedValue(failure(status)); await renderLogin(); await fill(); submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Email, username or password is incorrect.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.queryByText(/account exists/)).not.toBeInTheDocument();
  });
  it('handles network failures', async () => {
    post.mockRejectedValue(failure()); await renderLogin(); await fill(); submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to connect.');
  });
  it('blocks duplicate submissions while loading', async () => {
    let resolve!: (value: unknown) => void;
    post.mockImplementation(() => new Promise(r => { resolve = r; }));
    await renderLogin(); await fill(); submit();
    const button = screen.getByRole('button', { name: /Signing in/ });
    expect(button).toBeDisabled(); expect(screen.getByLabelText('Password')).toHaveValue('');
    fireEvent.submit(button.closest('form')!); expect(post).toHaveBeenCalledTimes(1);
    resolve({ data: {} }); await screen.findByRole('alert');
  });
  it('rejects malformed responses and unsupported roles', async () => {
    post.mockResolvedValue({ data: { success: true, data: { user: { ...user, role: 'SUPERUSER' } } } });
    await renderLogin(); await fill(); submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to sign in.');
    expect(screen.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  });
  it('toggles password visibility and theme', async () => {
    await renderLogin(); await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(screen.getByRole('main')).toHaveClass('theme-dark');
  });
  it.each([400, 422, 429, 500, 404])('maps HTTP %s to a safe message', status => {
    expect(loginErrorMessage(failure(status))).not.toMatch(/private|database|exists/);
  });
  it('maps timeouts', () => { expect(loginErrorMessage(failure(undefined, 'ECONNABORTED'))).toMatch(/timed out/); });
});


describe('session lifecycle', () => {
  it.each([401,403])('handles a real client HTTP %s through the React route guard',async status=>{
    const original=apiClient.defaults.adapter,expired=vi.fn(),unsubscribe=onSessionExpired(expired);
    get.mockImplementation((url,config)=>realGet(url,config));
    apiClient.defaults.adapter=async config=>{
      const response={config,status:200,statusText:'OK',headers:new AxiosHeaders(),data:{success:true,data:{user}}};
      if(String(config.url).includes('/auth/me'))return response;
      throw new AxiosError('internal error','ERR_BAD_REQUEST',config,undefined,{...response,status,data:{success:false,error:{message:'private SQL details'}}});
    };
    try{
      render(<App/>);
      if(status===401){
        await screen.findByRole('heading',{name:'Sign in to your workspace'});
        expect(window.location.pathname).toBe('/login');
        expect(expired).toHaveBeenCalledTimes(1);
        expect(post).not.toHaveBeenCalled();
      }else{
        await screen.findAllByRole('alert');
        expect(screen.getByRole('heading',{name:/Good (morning|afternoon|evening), Test/})).toBeVisible();
        expect(window.location.pathname).toBe('/fleet/dashboard');
        expect(expired).not.toHaveBeenCalled();
        expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
      }
    }finally{apiClient.defaults.adapter=original;unsubscribe();}
  });
  it('rejects malformed permission metadata before rendering protected routes',async()=>{
    get.mockResolvedValue({data:{success:true,data:{user:{...user,permissions:{}}}}});
    await renderLogin();
    expect(screen.getByRole('status')).toHaveTextContent('Unable to restore your session');
  });
  it('redirects an expired protected session to login without loops',async()=>{
    restored();render(<App/>);await screen.findByRole('heading',{name:/Good (morning|afternoon|evening)/});
    act(()=>{expireSession();expireSession();});
    await screen.findByRole('heading',{name:'Sign in to your workspace'});
    expect(window.location.pathname).toBe('/login');
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading',{name:/Good (morning|afternoon|evening)/})).not.toBeInTheDocument();
  });
  it('does not restore a logged-out user from a delayed focus check',async()=>{
    restored();post.mockResolvedValue({data:{success:true,data:null}});
    render(<App/>);await screen.findByRole('heading',{name:/Good (morning|afternoon|evening)/});
    let resolve!:(value:unknown)=>void;
    get.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
    fireEvent(window,new Event('focus'));
    await userEvent.click(screen.getByTitle('Sign out'));
    await screen.findByRole('heading',{name:'Sign in to your workspace'});
    await act(async()=>resolve({data:{success:true,data:{user}}}));
    expect(screen.getByRole('heading',{name:'Sign in to your workspace'})).toBeVisible();
  });

  it.each(roleCatalog)('restores $code into its own workspace', async role => {
    const account={...user,role:role.label,permissions:['dashboard.'+role.prefix+'.read']};
    get.mockImplementation(async url=>({data:{success:true,data:String(url).includes('/auth/')?{user:account}:otherData(String(url))}}));
    render(<App/>);
    await screen.findByRole('heading',{name:/Good (morning|afternoon|evening), Test/});
    expect(window.location.pathname).toBe('/'+role.prefix+'/dashboard');
    expect(screen.queryByRole('link',{name:'Users'})).not.toBeInTheDocument();
  });
  it('refetches operational dashboard metrics when the scope changes',async()=>{
    get.mockImplementation(async url=>({data:{success:true,data:String(url).includes('/auth/')?{user}:String(url).endsWith('/context')?{...otherData('/context'),projects:[{id:'project-1',name:'Assigned project'}]}:otherData(String(url).split('?')[0])}}));
    render(<App/>);
    const filter=await screen.findByLabelText('Project or warehouse filter');
    await screen.findByRole('option',{name:'Assigned project'});
    fireEvent.change(filter,{target:{value:'project-1'}});
    await screen.findByRole('heading',{name:/Good (morning|afternoon|evening), Test/});
    expect(get).toHaveBeenCalledWith('/api/v1/fleet/dashboard?project_id=project-1',{withCredentials:true});
  });
  it('blocks an auditor from an administrative URL',async()=>{
    window.history.replaceState({},'', '/admin/users');
    get.mockImplementation(async()=>({data:{success:true,data:{user:{...user,role:'Auditor'}}}}));
    render(<App/>);
    expect(await screen.findByRole('heading',{name:'Access Denied'})).toBeVisible();
    expect(get).not.toHaveBeenCalledWith('/api/v1/admin/users');
  });
  it('renders auditor inventory without write controls',async()=>{
    window.history.replaceState({},'', '/auditor/warehouse-inventory');
    const account={...user,role:'Auditor',permissions:['dashboard.auditor.read','inventory.read']};
    get.mockImplementation(async url=>({data:{success:true,data:String(url).includes('/auth/')?{user:account}:otherData(String(url))}}));
    render(<App/>);
    await screen.findByRole('heading',{name:'Inventory'});
    expect(screen.queryByRole('button',{name:/Create|Add|Edit/})).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/api/v1/warehouse/inventory',{withCredentials:true});
  });
  it('restores an authenticated user before rendering the dashboard', async () => {
    restored();
    render(<App/>);
    expect(screen.getByRole('status')).toHaveTextContent('Restoring your session');
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening), Test/ });
    expect(get).toHaveBeenCalledWith('/api/v1/auth/me', { withCredentials: true });
  });
  it('reports restoration failures without displaying protected content', async () => {
    get.mockRejectedValue(failure(503));
    await renderLogin();
    expect(screen.getByRole('status')).toHaveTextContent('Unable to restore your session');
    expect(screen.queryByRole('heading', { name: /Good (morning|afternoon|evening)/ })).not.toBeInTheDocument();
  });
  it('invalidates the backend session before clearing authentication', async () => {
    restored();
    post.mockResolvedValue({ data: { success: true } });
    render(<App/>);
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening)/ });
    await userEvent.click(screen.getByTitle('Sign out'));
    await screen.findByRole('heading', { name: 'Sign in to your workspace' });
    expect(post).toHaveBeenCalledWith('/api/v1/auth/logout', {}, { withCredentials: true });
  });
  it('keeps the session visible and reports failed logout', async () => {
    restored();
    post.mockRejectedValue(failure(503));
    render(<App/>);
    await screen.findByRole('heading', { name: /Good (morning|afternoon|evening)/ });
    await userEvent.click(screen.getByTitle('Sign out'));
    expect(await screen.findByText('This service is temporarily unavailable. Please try again.')).toBeVisible();
    expect(screen.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
  });
});

describe('request an account', () => {
  async function openRequest() {
    await renderLogin();
    await userEvent.click(screen.getByRole('button', { name: 'Request an account' }));
    await screen.findByRole('heading', { name: 'Request an account' });
  }
  it('offers every non-admin role from the role catalog', async () => {
    await openRequest();
    const roles = screen.getAllByRole('radio').map(r => (r as HTMLInputElement).value);
    expect(roles).toEqual(roleCatalog.filter(role => role.code !== 'ADMIN').map(role => role.code));
    expect(screen.queryByText(/^Admin$/)).not.toBeInTheDocument();
  });
  it('validates before sending anything', async () => {
    await openRequest();
    const keyboard = userEvent.setup();
    await keyboard.type(screen.getByLabelText('Full name'), 'New Person');
    await keyboard.type(screen.getByLabelText('Work email'), 'new@example.com');
    await keyboard.type(screen.getByLabelText('Company code'), 'QOR-HQ-01');
    await keyboard.type(screen.getByLabelText('Password'), 'long-enough-password');
    await keyboard.type(screen.getByLabelText('Confirm password'), 'different-password');
    fireEvent.submit(screen.getByRole('button', { name: 'Send request' }).closest('form')!);
    expect(screen.getByText('Passwords do not match.')).toBeVisible();
    expect(post).not.toHaveBeenCalled();
  });
  it('sends the request and explains that an administrator must approve it', async () => {
    post.mockResolvedValue({ data: { success: true } });
    await openRequest();
    const keyboard = userEvent.setup();
    await keyboard.type(screen.getByLabelText('Full name'), 'New Person');
    await keyboard.type(screen.getByLabelText('Work email'), 'new@example.com');
    await keyboard.type(screen.getByLabelText('Company code'), 'QOR-HQ-01');
    await keyboard.click(screen.getByRole('radio', { name: /Procurement officer/ }));
    await keyboard.type(screen.getByLabelText('Password'), 'long-enough-password');
    await keyboard.type(screen.getByLabelText('Confirm password'), 'long-enough-password');
    fireEvent.submit(screen.getByRole('button', { name: 'Send request' }).closest('form')!);
    await screen.findByRole('heading', { name: 'Request sent' });
    expect(post).toHaveBeenCalledWith('/api/v1/auth/access-requests', { fullName: 'New Person', email: 'new@example.com', organizationCode: 'QOR-HQ-01', requestedRole: 'PROCUREMENT_OFFICER', password: 'long-enough-password' }, { withCredentials: true });
    await userEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    await screen.findByRole('heading', { name: 'Sign in to your workspace' });
  });
  it('says clearly when the company code is wrong', async () => {
    post.mockRejectedValue(Object.assign(failure(404), { response: { status: 404, data: { success: false, error: { code: 'COMPANY_NOT_FOUND' } } } }));
    await openRequest();
    const keyboard = userEvent.setup();
    await keyboard.type(screen.getByLabelText('Full name'), 'New Person');
    await keyboard.type(screen.getByLabelText('Work email'), 'new@example.com');
    await keyboard.type(screen.getByLabelText('Company code'), 'WRONG');
    await keyboard.type(screen.getByLabelText('Password'), 'long-enough-password');
    await keyboard.type(screen.getByLabelText('Confirm password'), 'long-enough-password');
    fireEvent.submit(screen.getByRole('button', { name: 'Send request' }).closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not find that company code');
    expect(screen.queryByRole('heading', { name: 'Request sent' })).not.toBeInTheDocument();
  });
  it('shows a safe message when sending fails', async () => {
    post.mockRejectedValue(failure(429));
    await openRequest();
    const keyboard = userEvent.setup();
    await keyboard.type(screen.getByLabelText('Full name'), 'New Person');
    await keyboard.type(screen.getByLabelText('Work email'), 'new@example.com');
    await keyboard.type(screen.getByLabelText('Company code'), 'QOR-HQ-01');
    await keyboard.type(screen.getByLabelText('Password'), 'long-enough-password');
    await keyboard.type(screen.getByLabelText('Confirm password'), 'long-enough-password');
    fireEvent.submit(screen.getByRole('button', { name: 'Send request' }).closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });
});

describe('account notification preference (proposal 016)', () => {
  it('loads the routine sign-in preference, saves a change, and rolls back on failure', async () => {
    const original = apiClient.defaults.adapter;
    const writes: unknown[] = []; let fail = false;
    get.mockImplementation((url, config) => realGet(url, config));
    apiClient.defaults.adapter = async config => {
      const ok = (data: unknown) => ({ config, status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: { success: true, data } });
      const url = String(config.url);
      if (url.includes('/auth/me')) return ok({ user });
      if (url.endsWith('/account/notifications') && config.method === 'patch') {
        writes.push(JSON.parse(String(config.data)));
        if (fail) throw new AxiosError('rejected', 'ERR_BAD_RESPONSE', config, undefined, { ...ok(null), status: 500, data: { success: false, error: { message: 'Could not save.' } } });
        return ok(JSON.parse(String(config.data)));
      }
      if (url.endsWith('/account/notifications')) return ok({ notify_routine_sign_in: false });
      throw new AxiosError('not needed here', 'ERR_BAD_REQUEST', config, undefined, { ...ok(null), status: 403, data: { success: false, error: { message: 'Forbidden' } } });
    };
    try {
      render(<App />);
      await userEvent.click(await screen.findByTitle('Account settings'));
      const box = await screen.findByRole('checkbox', { name: 'Email me every time I sign in' });
      await vi.waitFor(() => expect(box).toBeEnabled());
      expect(box).not.toBeChecked();
      expect(screen.getByText(/new device, password reset requests and password changes are always sent/)).toBeVisible();
      await userEvent.click(box);
      expect(await screen.findByText('Notification preference saved.')).toBeVisible();
      expect(box).toBeChecked();
      fail = true;
      await userEvent.click(box);
      await vi.waitFor(() => expect(box).toBeChecked()); // reverted after the failed save
      expect(writes).toEqual([{ notify_routine_sign_in: true }, { notify_routine_sign_in: false }]);
    } finally { apiClient.defaults.adapter = original; }
  });
});
