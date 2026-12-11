import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { hashSync } from 'bcryptjs';
import { pool } from '../src/config/database';
import { createApp } from '../src/app';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env';
const query = vi.spyOn(pool, 'query');
const password = 'Test-only-secret!';
const row = { id: 'b0000000-0000-0000-0000-000000000001', email: 'member@example.com', full_name: 'Example Member', role: 'ADMIN', is_active: true, organization_id: 'a0000000-0000-0000-0000-000000000001', password_hash: hashSync(password, 12) };
const response = (rows: unknown[]) => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });
beforeEach(() => { query.mockReset(); });
describe('authentication API with isolated database and session store', () => {
  it('rejects invalid input without querying the database', async () => {
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ email: 'invalid', password: '' });
    expect(res.status).toBe(400); expect(query).not.toHaveBeenCalled();
  });
  it('uses identical status and error for unknown email, wrong password, disabled and unsupported accounts', async () => {
    const app = createApp(new session.MemoryStore());
    const results = [];
    for (const rows of [[], [row], [{ ...row, is_active: false }], [{ ...row, role: 'VIEWER' }]]) {
      query.mockResolvedValueOnce(response(rows));
      const res = await request(app).post('/api/v1/auth/login').send({ email: row.email, password: rows[0] === row ? 'incorrect' : password });
      expect(res.status).toBe(401); results.push(res.body.error);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    for (const error of results) expect(error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Email, username or password is incorrect.' });
  });
  it('creates a cookie session, restores fresh server roles, and invalidates on logout', async () => {
    query.mockResolvedValue(response([row]));
    const app = createApp(new session.MemoryStore());
    const agent = request.agent(app);
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
    const login = await agent.post('/api/v1/auth/login').send({ email: row.email, password });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken;
    expect(typeof token).toBe('string');
    const claims = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: row.id, iss: env.JWT_ISSUER, aud: env.JWT_AUDIENCE });
    expect(claims.exp).toBeTypeOf('number');
    expect(Object.keys(claims).sort()).toEqual(['aud', 'av', 'exp', 'iat', 'iss', 'sub']);
    expect(login.body.data.user.role).toBe('Admin');
    expect(login.body.data.user.password_hash).toBeUndefined();
    const sessionCookie = login.headers['set-cookie'].find((c: string) => c.startsWith('qorvenz.sid='));
    expect(sessionCookie).toMatch(/HttpOnly/);
    expect(sessionCookie).toMatch(/SameSite=Lax/);
    const cookie = sessionCookie.split(';')[0];
    query.mockResolvedValue(response([{ ...row, role: 'FLEET_MANAGER' }]));
    const restored = await agent.get('/api/v1/auth/session');
    expect(restored.body.data.user.role).toBe('Fleet manager');
    expect(restored.headers['cache-control']).toBe('no-store');
    expect((await agent.post('/api/v1/auth/logout')).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/session').set('Cookie', cookie)).status).toBe(401);
  });
  it('accepts a valid bearer token and rejects modified tokens', async () => {
    query.mockResolvedValue(response([row]));
    const app = createApp(new session.MemoryStore());
    const login = await request(app).post('/api/v1/auth/login').send({ email: row.email, password });
    const token = login.body.data.accessToken as string;
    query.mockResolvedValue(response([row]));
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}tampered`)).status).toBe(401);
  });
  it('returns 401 TOKEN_EXPIRED / INVALID_TOKEN on /me and /logout for bad bearer tokens', async () => {
    const app = createApp(new session.MemoryStore());
    const expired = jwt.sign({ sub: row.id, av: 0, exp: Math.floor(Date.now() / 1000) - 60 }, env.JWT_SECRET, {
      algorithm: 'HS256', issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    const meExpired = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`);
    expect(meExpired.status).toBe(401);
    expect(meExpired.body.error.code).toBe('TOKEN_EXPIRED');

    const logoutExpired = await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${expired}`);
    expect(logoutExpired.status).toBe(401);
    expect(logoutExpired.body.error.code).toBe('TOKEN_EXPIRED');

    const logoutInvalid = await request(app).post('/api/v1/auth/logout').set('Authorization', 'Bearer not-a-jwt');
    expect(logoutInvalid.status).toBe(401);
    expect(logoutInvalid.body.error.code).toBe('INVALID_TOKEN');

    const logoutEmpty = await request(app).post('/api/v1/auth/logout').set('Authorization', 'Bearer   ');
    expect(logoutEmpty.status).toBe(401);
    expect(logoutEmpty.body.error.code).toBe('INVALID_TOKEN');
  });
  it('revokes bearer tokens via auth_version on bearer logout and uses consistent bearer-first precedence', async () => {
    query.mockResolvedValue(response([row]));
    const app = createApp(new session.MemoryStore());
    const agent = request.agent(app);
    const cookieLogin = await agent.post('/api/v1/auth/login').send({ email: row.email, password });
    expect(cookieLogin.status).toBe(200);

    const otherRow = { ...row, id: 'b0000000-0000-0000-0000-000000000002', email: 'other@example.com', role: 'FLEET_MANAGER', auth_version: 0 };
    const otherToken = jwt.sign({ sub: otherRow.id, av: 0 }, env.JWT_SECRET, {
      algorithm: 'HS256', expiresIn: '5m', issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });

    // When both cookie and Bearer are sent, Bearer takes precedence on /me just like requireAuth.
    query.mockResolvedValueOnce(response([otherRow]));
    const meWithBoth = await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${otherToken}`);
    expect(meWithBoth.status).toBe(200);
    expect(meWithBoth.body.data.user.email).toBe('other@example.com');

    // Empty Bearer header fails 401 rather than silently falling back to the cookie.
    const emptyBearerWithCookie = await agent.get('/api/v1/auth/me').set('Authorization', 'Bearer ');
    expect(emptyBearerWithCookie.status).toBe(401);
    expect(emptyBearerWithCookie.body.error.code).toBe('INVALID_TOKEN');

    // Bearer logout bumps auth_version and rejects subsequent reuse of the revoked token.
    query.mockResolvedValueOnce(response([otherRow])).mockResolvedValueOnce(response([]));
    const bearerLogout = await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${otherToken}`);
    expect(bearerLogout.status).toBe(200);

    query.mockResolvedValueOnce(response([{ ...otherRow, auth_version: 1 }]));
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${otherToken}`)).status).toBe(401);

    query.mockResolvedValueOnce(response([{ ...otherRow, auth_version: 1 }]));
    expect((await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${otherToken}`)).status).toBe(401);
  });
  it('revokes access for a disabled user', async () => {
    query.mockResolvedValue(response([row]));
    const agent = request.agent(createApp(new session.MemoryStore()));
    await agent.post('/api/v1/auth/login').send({ email: row.email, password });
    query.mockResolvedValue(response([{ ...row, is_active: false }]));
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
  });
  it('does not leak database failures', async () => {
    query.mockRejectedValue(new Error('private SQL details'));
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ email: row.email, password });
    expect(res.status).toBe(503); expect(JSON.stringify(res.body)).not.toMatch(/SQL|stack|private/);
  });
  it('rejects cross-origin login and unknown browser-supplied roles', async () => {
    const app = createApp(new session.MemoryStore());
    expect((await request(app).post('/api/v1/auth/login').set('Origin', 'https://untrusted.example').send({ email: row.email, password })).status).toBe(403);
    expect((await request(app).post('/api/v1/auth/login').send({ email: row.email, password, role: 'SUPERUSER' })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
  it('role-based login: the selected role must match the stored role and can never grant one', async () => {
    const driver = { ...row, role: 'FLEET_MANAGER' };
    const app = createApp(new session.MemoryStore());
    query.mockResolvedValueOnce(response([driver]));
    const escalation = await request(app).post('/api/v1/auth/login').send({ email: row.email, password, role: 'ADMIN' });
    expect(escalation.status).toBe(403);
    expect(escalation.body.error.code).toBe('ROLE_MISMATCH');
    expect(escalation.headers['set-cookie']).toBeUndefined();
    expect(escalation.body.data).toBeUndefined();
    query.mockResolvedValueOnce(response([driver]));
    const allowed = await request(app).post('/api/v1/auth/login').send({ email: row.email, password, role: 'FLEET_MANAGER' });
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.user.role).toBe('Fleet manager');
    query.mockResolvedValueOnce(response([driver]));
    const wrongPassword = await request(app).post('/api/v1/auth/login').send({ email: row.email, password: 'incorrect', role: 'ADMIN' });
    expect(wrongPassword.status).toBe(401);
  });
  it.each(['ADMIN','FLEET_MANAGER','WAREHOUSE_MANAGER'])('rejects public self-provisioning of %s accounts', async role=>{
    const res=await request(createApp(new session.MemoryStore())).post('/api/v1/auth/signup').send({fullName:'New Person',email:'new@example.com',password:'long-enough-1',role});
    expect(res.status).toBe(403);expect(query).not.toHaveBeenCalled();expect(res.headers['set-cookie']).toBeUndefined();
  });
  it('rejects malformed JSON without returning a stack trace', async () => {
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad-json');
    expect(res.status).toBe(400); expect(JSON.stringify(res.body)).not.toMatch(/stack|SyntaxError/);
  });
  it('rate limits repeated login attempts', async () => {
    const app = createApp(new session.MemoryStore());
    for (let count = 0; count < 20; count++) await request(app).post('/api/v1/auth/login').send({});
    expect((await request(app).post('/api/v1/auth/login').send({})).status).toBe(429);
  });
  it('rate limits failed attempts against one account, whatever the casing of the email', async () => {
    query.mockResolvedValue(response([row]));
    const app = createApp(new session.MemoryStore());
    for (let count = 0; count < 10; count++) {
      const email = count % 2 ? row.email.toUpperCase() : row.email;
      expect((await request(app).post('/api/v1/auth/login').send({ email, password: 'incorrect' })).status).toBe(401);
    }
    expect((await request(app).post('/api/v1/auth/login').send({ email: row.email, password })).status).toBe(429);
    // Other accounts are not affected by one account's limit.
    query.mockResolvedValue(response([{ ...row, id: '22222222-2222-4222-8222-222222222222', email: 'other@example.com' }]));
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'other@example.com', password })).status).toBe(200);
  });
  it('does not count successful sign-ins toward the per-account limit', async () => {
    query.mockResolvedValue(response([row]));
    const app = createApp(new session.MemoryStore());
    for (let count = 0; count < 12; count++) {
      expect((await request(app).post('/api/v1/auth/login').send({ email: row.email, password })).status).toBe(200);
    }
  });
  it('refuses to sign in an account that is not assigned to a company', async () => {
    query.mockResolvedValue(response([{ ...row, organization_id: null }]));
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ email: row.email, password });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(res.body.data?.accessToken).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});
