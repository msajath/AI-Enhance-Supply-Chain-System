import { Link } from 'react-router-dom';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { login, loginErrorMessage, requestAccess, requestErrorMessage, type AuthUser, type RequestedRole } from '../services/auth';
import { Brand } from '../components/Brand';
import Icon from '../components/Icon';
import { OperationsScene } from '../components/OperationsScene';
import demoRoles from '../demoRoles.json';
import { roleCatalog } from '../services/roles';

type Theme = 'light' | 'dark';

/** Split sign-in layout: form on the left, the live construction-site drawing on the right. */
export function AuthLayout({ theme, toggleTheme, children, dense = false }: { theme: Theme; toggleTheme: () => void; children: ReactNode; dense?: boolean }) {
  const themeLabel = `Switch to ${theme === 'light' ? 'dark' : 'light'} theme`;
  return <main className={`login-page ${dense ? 'login-dense' : ''} ${theme === 'dark' ? 'theme-dark' : ''}`}>
    <section className="auth-panel">
      <header className="auth-top">
        <Brand/>
        <button type="button" className="icon-button theme-toggle" onClick={toggleTheme} aria-label={themeLabel} title={themeLabel}><Icon name={theme === 'light' ? 'moon' : 'sun'} size={18}/></button>
      </header>
      <div className="auth-body">{children}</div>
      <footer className="auth-footer">© {new Date().getFullYear()} Qorvenz Technologies</footer>
    </section>
    <aside className="auth-visual ops-visual">
      <OperationsScene/>
    </aside>
  </main>;
}

// Quick demo logins (development only). Passwords come from SEED_PASSWORD_* in the root .env
// via vite.config.ts, so they always match what `npm run db:seed` created.
const DEMO_PASSWORDS = typeof __DEMO_PASSWORDS__ !== 'undefined' ? __DEMO_PASSWORDS__ : null;
const DEMO_ACCOUNTS = DEMO_PASSWORDS ? [
  { role: 'Admin', email: 'admin@demo.qorvenz.test', password: DEMO_PASSWORDS.admin, icon: 'settings' as const },
  { role: 'Fleet Manager', email: 'fleet@demo.qorvenz.test', password: DEMO_PASSWORDS.fleet, icon: 'truck' as const },
  { role: 'Warehouse Manager', email: 'warehouse.cen@demo.qorvenz.test', password: DEMO_PASSWORDS.warehouse, icon: 'package' as const },
  { role: 'Matara Storekeeper', email: 'storekeeper.mat@demo.qorvenz.test', password: DEMO_PASSWORDS.storekeeper, icon: 'box' as const },
  ...demoRoles.filter(account => DEMO_PASSWORDS.additional[account.email]).map(account => ({
    role: account.role, email: account.email, password: DEMO_PASSWORDS.additional[account.email], icon: 'settings' as const,
  })),
] : [];

// An identifier with '@' is an email; anything else must be a username (same rule as the API and migration 014).
const isLoginIdentifier = (value: string) => {
  const id = value.trim().toLowerCase();
  return id.includes('@') ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) : /^[a-z0-9._-]{3,32}$/.test(id);
};

export default function LoginPage({ onSignIn, sessionError, email, setEmail, theme, toggleTheme }: { onSignIn: (user: AuthUser) => void; sessionError: string; email: string; setEmail: (value: string) => void; theme: Theme; toggleTheme: () => void }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [selectedPortal, setSelectedPortal] = useState<(typeof roleCatalog)[number]['code'] | ''>('');
  const [loginError, setLoginError] = useState('');
  const [errors, setErrors] = useState({ email: '', password: '' });
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);

  const fillDemoAccount = (account: (typeof DEMO_ACCOUNTS)[number]) => {
    setEmail(account.email);
    setSelectedPortal('');
    setPassword(account.password);
    // No password in .env for this account: let the person type it.
    if (!account.password) window.setTimeout(() => document.getElementById('login-password')?.focus(), 0);
    setErrors({ email: '', password: '' });
    setLoginError('');
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    const next = {
      email: !email.trim() ? 'Email or username is required.' : !isLoginIdentifier(email) ? 'Enter a valid email or username.' : '',
      password: !password ? 'Password is required.' : '',
    };
    setErrors(next);
    setLoginError('');
    if (next.email || next.password) {
      document.getElementById(next.email ? 'login-email' : 'login-password')?.focus();
      return;
    }
    submitting.current = true;
    setLoading(true);
    const credentials = { identifier: email.trim().toLowerCase(), password, ...(selectedPortal ? { role: selectedPortal } : {}) };
    setPassword('');
    try { onSignIn(await login(credentials)); }
    catch (error) { setLoginError(loginErrorMessage(error)); }
    finally { submitting.current = false; setLoading(false); }
  };

  if (requesting) return <RequestAccessPage theme={theme} toggleTheme={toggleTheme} onBack={() => setRequesting(false)}/>;
  return <AuthLayout theme={theme} toggleTheme={toggleTheme}>
    <h1 className="auth-title">Sign in to your workspace</h1>
    <p className="auth-lead">Use your Qorvenz work account.</p>
    {DEMO_ACCOUNTS.length > 0 && <div className="demo-accounts-panel">
      <div className="demo-accounts-top">
        <span className="demo-badge">Quick Demo Access</span>
        <span className="demo-password-note">Click a role to fill in its login</span>
      </div>
      <div className="demo-accounts-list">
        {DEMO_ACCOUNTS.map((acc) => {
          const isSelected = email === acc.email;
          return (
            <button
              key={acc.email}
              type="button"
              className={`demo-row-btn ${isSelected ? 'selected' : ''}`}
              onClick={() => fillDemoAccount(acc)}
              title={`Fill ${acc.role} credentials`}
            >
              <div className="demo-row-left">
                <span className="demo-row-icon"><Icon name={acc.icon} size={15}/></span>
                <strong className="demo-row-role">{acc.role}</strong>
              </div>
              <span className="demo-row-email">{acc.email}</span>
            </button>
          );
        })}
      </div>
    </div>}
    {sessionError && <p className="form-error" role="status">{sessionError}</p>}
    <form className="auth-form" noValidate onSubmit={submit} aria-busy={loading}>
      <div className="field">
        <label htmlFor="login-role">Workspace role</label>
        <select id="login-role" disabled={loading} value={selectedPortal} onChange={event => setSelectedPortal(event.target.value as typeof selectedPortal)}>
          <option value="">Use my assigned role</option>
          {roleCatalog.map(role => <option key={role.code} value={role.code}>{role.label}{role.code === 'DRIVER' ? ' (legacy)' : ''}</option>)}
        </select>
        <small className="field-hint">Your account must already have the selected role.</small>
      </div>
      <div className="field">
        <label htmlFor="login-email">Email or username</label>
        <input id="login-email" aria-invalid={!!errors.email} aria-describedby={errors.email ? 'email-error' : undefined} disabled={loading} type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@company.com or username"/>
        {errors.email && <p id="email-error" className="field-error" role="alert">{errors.email}</p>}
      </div>
      <div className="field">
        <div className="field-row">
          <label htmlFor="login-password">Password</label>
          <Link className="link-button" to="/forgot-password">Forgot password?</Link>
        </div>
        <div className="input-with-action">
          <input id="login-password" aria-invalid={!!errors.password} aria-describedby={errors.password ? 'password-error' : undefined} disabled={loading} type={showPassword ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)}/>
          <button type="button" className="input-action" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button>
        </div>
        {errors.password && <p id="password-error" className="field-error" role="alert">{errors.password}</p>}
      </div>
      {loginError && <div className="form-error" role="alert">{loginError}</div>}
      <button type="submit" className="button button-primary button-block" disabled={loading}>
        {loading ? <><span className="spinner" aria-hidden="true"/>Signing in...</> : 'Sign in'}
      </button>
    </form>
    <p className="auth-switch">New to Qorvenz? <button type="button" className="link-button" onClick={() => setRequesting(true)}>Request an account</button></p>
  </AuthLayout>;
}

const ROLE_OPTIONS = roleCatalog.filter(role => role.code !== 'ADMIN').map(role => ({
  value: role.code,
  label: role.code === 'DRIVER' ? 'Driver (legacy)' : role.label,
  note: 'Administrator approval required',
  icon: 'route' as const,
}));

type RequestField = 'fullName' | 'email' | 'organizationCode' | 'password' | 'confirm';

/**
 * "Request an account" page. The request is saved on the server and an administrator
 * approves or rejects it under Admin > Access requests. Admin accounts cannot be requested.
 * Laid out in two columns so the whole form fits on one screen without scrolling.
 */
function RequestAccessPage({ theme, toggleTheme, onBack }: { theme: Theme; toggleTheme: () => void; onBack: () => void }) {
  const [form, setForm] = useState({ fullName: '', email: '', organizationCode: '', requestedRole: 'WAREHOUSE_MANAGER' as RequestedRole, password: '', confirm: '' });
  const [errors, setErrors] = useState<Partial<Record<RequestField, string>>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const roleMenuRef = useRef<HTMLDivElement>(null);
  const submitting = useRef(false);
  const set = (key: RequestField) => (event: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: event.target.value }));

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (roleMenuRef.current && !roleMenuRef.current.contains(event.target as Node)) {
        setRoleMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const selectedRole = ROLE_OPTIONS.find((o) => o.value === form.requestedRole) ?? ROLE_OPTIONS[0];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    const next: Partial<Record<RequestField, string>> = {};
    if (!form.fullName.trim()) next.fullName = 'Full name is required.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
    if (!form.organizationCode.trim()) next.organizationCode = 'Company code is required.';
    if (form.password.length < 12) next.password = 'Use at least 12 characters.';
    else if (form.password !== form.confirm) next.confirm = 'Passwords do not match.';
    setErrors(next); setError('');
    const first = Object.keys(next)[0];
    if (first) { document.getElementById('request-' + first)?.focus(); return; }
    submitting.current = true; setLoading(true);
    try {
      await requestAccess({ fullName: form.fullName.trim(), email: form.email.trim(), organizationCode: form.organizationCode.trim(), requestedRole: form.requestedRole, password: form.password });
      setSent(true);
    } catch (submitError) { setError(requestErrorMessage(submitError)); }
    finally { submitting.current = false; setLoading(false); setForm((f) => ({ ...f, password: '', confirm: '' })); }
  };

  if (sent) return <AuthLayout theme={theme} toggleTheme={toggleTheme}>
    <span className="request-done" aria-hidden="true"><Icon name="check" size={22}/></span>
    <h1 className="auth-title">Request sent</h1>
    <p className="auth-lead">Your administrator will review it. Once it is approved you can sign in with <strong>{form.email.trim()}</strong> and the password you chose.</p>
    <button type="button" className="button button-primary button-block request-back" onClick={onBack}>Back to sign in</button>
  </AuthLayout>;

  const field = (key: RequestField, label: string, props: React.InputHTMLAttributes<HTMLInputElement>, hint?: string, wide = false) =>
    <div className={`field ${wide ? 'field-wide' : ''}`}>
      <label htmlFor={'request-' + key}>{label}</label>
      <input id={'request-' + key} value={form[key]} onChange={set(key)} disabled={loading} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? 'request-' + key + '-error' : hint ? 'request-' + key + '-hint' : undefined} {...props}/>
      {errors[key] ? <p id={'request-' + key + '-error'} className="field-error" role="alert">{errors[key]}</p>
        : hint && <p id={'request-' + key + '-hint'} className="field-hint">{hint}</p>}
    </div>;

  return <AuthLayout theme={theme} toggleTheme={toggleTheme} dense>
    <h1 className="auth-title">Request an account</h1>
    <p className="auth-lead">Your administrator approves every new account.</p>
    <form className="auth-form request-form" noValidate onSubmit={submit} aria-busy={loading}>
      {field('fullName', 'Full name', { autoComplete: 'name' })}
      {field('email', 'Work email', { type: 'email', autoComplete: 'email', placeholder: 'name@company.com' })}
      {field('organizationCode', 'Company code', { autoComplete: 'organization', placeholder: 'e.g. QOR-HQ-01' }, 'Ask your administrator. It is shown on their Settings page.', true)}
      <div className="field field-wide role-select-field" ref={roleMenuRef}>
        <label id="role-select-label" htmlFor="role-select-trigger">Role you need</label>
        <div className="role-select-wrapper">
          <button
            id="role-select-trigger"
            type="button"
            className={`role-select-bar ${roleMenuOpen ? 'open' : ''}`}
            onClick={() => setRoleMenuOpen((v) => !v)}
            disabled={loading}
            aria-haspopup="listbox"
            aria-expanded={roleMenuOpen}
            aria-label={`Role you need: ${selectedRole.label}. Click to select your role`}
          >
            <div className="role-select-current">
              <span className="role-select-icon"><Icon name={selectedRole.icon} size={18}/></span>
              <div className="role-select-text">
                <strong>{selectedRole.label}</strong>
                <small>— {selectedRole.note}</small>
              </div>
            </div>
            <span className={`role-select-chevron ${roleMenuOpen ? 'chevron-up' : ''}`} aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </span>
          </button>

          <div
            className={`role-select-dropdown ${roleMenuOpen ? 'open' : ''}`}
            role="listbox"
            aria-labelledby="role-select-label"
          >
            {ROLE_OPTIONS.map((o) => {
              const isSelected = form.requestedRole === o.value;
              return (
                <label
                  key={o.value}
                  className={`role-select-option ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setForm((f) => ({ ...f, requestedRole: o.value }));
                    setRoleMenuOpen(false);
                  }}
                >
                  <input
                    type="radio"
                    name="requested-role"
                    value={o.value}
                    checked={isSelected}
                    onChange={() => {
                      setForm((f) => ({ ...f, requestedRole: o.value }));
                      setRoleMenuOpen(false);
                    }}
                    className="visually-hidden"
                  />
                  <span className="role-opt-icon"><Icon name={o.icon} size={18}/></span>
                  <div className="role-opt-info">
                    <strong>{o.label}</strong>
                    <small>{o.note}</small>
                  </div>
                  {isSelected && <span className="role-opt-check"><Icon name="check" size={16}/></span>}
                </label>
              );
            })}
          </div>
        </div>
      </div>
      {field('password', 'Password', { type: 'password', autoComplete: 'new-password' }, 'At least 12 characters.')}
      {field('confirm', 'Confirm password', { type: 'password', autoComplete: 'new-password' })}
      {error && <div className="form-error field-wide" role="alert">{error}</div>}
      <button type="submit" className="button button-primary button-block field-wide" disabled={loading}>
        {loading ? <><span className="spinner" aria-hidden="true"/>Sending request...</> : 'Send request'}
      </button>
    </form>
    <p className="auth-switch">Already have an account? <button type="button" className="link-button" onClick={onBack}>Sign in instead</button></p>
  </AuthLayout>;
}
