import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import { hashSync } from 'bcryptjs';
import { pool } from '../src/config/database';
import { createApp } from '../src/app';
import { usernameField, USERNAME_PATTERN } from '../src/auth/username';
import { deviceDigest, readDeviceToken, recordSignInDevice, revokeDevice } from '../src/modules/auth/login-devices';
import { newDeviceEmail, notify, passwordChangedEmail, securityEmail, signInEmail } from '../src/modules/auth/security-mail';
import { recoveryEmail } from '../src/modules/auth/password-reset';
import { logger } from '../src/utils/logger';

const query = vi.spyOn(pool, 'query');
const password = 'Test-only-secret!';
const row = { id: 'b0000000-0000-0000-0000-000000000001', email: 'member@example.com', username: 'site.lead', full_name: 'Example Member', role: 'ADMIN', is_active: true, auth_version: 0, organization_id: 'a0000000-0000-0000-0000-000000000001', password_hash: hashSync(password, 4) };
const response = (rows: unknown[]) => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });
const sqlCalls = () => query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params: params as unknown[] }));

/** Fake users table: answers the email and username lookups the login route makes. */
function fakeUsers() {
  query.mockImplementation((async (text: unknown, params: unknown[] = []) => {
    const sql = String(text);
    if (/FROM users WHERE lower\(email\) = \$1/.test(sql)) return response(row.email === params[0] ? [row] : []);
    if (/FROM users WHERE lower\(username\) = \$1/.test(sql)) return response(row.username === params[0] ? [row] : []);
    return response([]);
  }) as never);
}

beforeEach(() => { query.mockReset(); vi.unstubAllEnvs(); });
afterEach(() => vi.unstubAllEnvs());

describe('username rules (migration 014)', () => {
  it.each(['ab', 'a'.repeat(33), 'has space', 'name@example.com', 'semi;colon', 'émile'])('rejects %j', value => {
    expect(usernameField.safeParse(value).success).toBe(false);
  });
  it('normalises case and whitespace and accepts the allowed characters', () => {
    expect(usernameField.parse('  Site.Lead_01-a ')).toBe('site.lead_01-a');
    expect(USERNAME_PATTERN.test('abc')).toBe(true);
    expect(usernameField.parse('')).toBeNull();
  });
});

describe('sign-in with email or username', () => {
  it.each([['email', 'Member@Example.com', 'lower(email)'], ['username', 'SITE.LEAD', 'lower(username)']])('signs the same account in by %s, case-insensitively', async (_kind, identifier, column) => {
    fakeUsers();
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ identifier, password });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ id: row.id, username: 'site.lead', dashboard: '/admin/dashboard' });
    expect(sqlCalls().find(c => c.sql.includes('FROM users WHERE'))!.sql).toContain(column);
  });

  it('keeps the original { email } request body working', async () => {
    fakeUsers();
    expect((await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ email: row.email, password })).status).toBe(200);
  });

  it('gives one generic error for a wrong password, unknown email and unknown username', async () => {
    fakeUsers();
    const app = createApp(new session.MemoryStore());
    const bodies = await Promise.all([{ identifier: 'site.lead', password: 'wrong-password!' }, { identifier: 'nobody@example.com', password }, { identifier: 'nobody', password }]
      .map(async body => (await request(app).post('/api/v1/auth/login').send(body)).body.error));
    for (const error of bodies) expect(error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Email, username or password is incorrect.' });
  });

  it('rejects a malformed identifier without touching the database', async () => {
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ identifier: 'a b', password });
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('sign-in device recognition (migration 015)', () => {
  it('reads only a well-formed device token from the Cookie header', () => {
    const token = 'A'.repeat(43);
    expect(readDeviceToken(`a=1; qz_device=${token}`)).toBe(token);
    expect(readDeviceToken('qz_device=short')).toBeUndefined();
    expect(readDeviceToken(`qz_device=${token}x`)).toBeUndefined();
  });

  it('recognises an active device only for the same user and never stores the raw token', async () => {
    query.mockResolvedValueOnce(response([{ id: 1 }]) as never);
    expect(await recordSignInDevice(row.id, 'B'.repeat(43))).toEqual({ isNew: false });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/user_id=\$2 AND revoked_at IS NULL/);
    expect(params).toEqual([deviceDigest('B'.repeat(43)), row.id]);
  });

  it('issues a fresh device when the token belongs to another user or is revoked (no cross-user association)', async () => {
    query.mockResolvedValueOnce(response([]) as never).mockResolvedValueOnce(response([]) as never);
    const result = await recordSignInDevice(row.id, 'C'.repeat(43));
    expect(result.isNew).toBe(true);
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.token).not.toBe('C'.repeat(43));
    const insert = query.mock.calls[1] as [string, unknown[]];
    expect(insert[1]).toEqual([row.id, deviceDigest(result.token!)]);
    expect(JSON.stringify(query.mock.calls)).not.toContain(result.token);
  });

  it("revokes only the caller's own device and refuses malformed ids", async () => {
    expect(await revokeDevice(row.id, '1; DROP TABLE users')).toBe(false);
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValueOnce({ ...response([]), rowCount: 0 } as never);
    expect(await revokeDevice(row.id, '42')).toBe(false);
    expect((query.mock.calls[0] as [string, unknown[]])[0]).toMatch(/id=\$1 AND user_id=\$2/);
  });

  it('sets the device cookie HttpOnly, SameSite=Strict and scoped to the auth API on a new device', async () => {
    fakeUsers();
    const res = await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ identifier: 'site.lead', password });
    const device = (res.headers['set-cookie'] as unknown as string[]).find(c => c.startsWith('qz_device='))!;
    expect(device).toMatch(/HttpOnly/); expect(device).toMatch(/SameSite=Strict/); expect(device).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('does not fail the sign-in when device bookkeeping fails', async () => {
    fakeUsers();
    const base = query.getMockImplementation()!;
    query.mockImplementation(((text: unknown, params: unknown[]) => /user_login_devices/.test(String(text)) ? Promise.reject(new Error('db down')) : base(text as never, params as never)) as never);
    expect((await request(createApp(new session.MemoryStore())).post('/api/v1/auth/login').send({ identifier: 'site.lead', password })).status).toBe(200);
  });
});

describe('security emails', () => {
  const context = { at: new Date('2026-12-11T02:15:00Z'), ipAddress: '203.0.113.9', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' };
  it.each([
    ['sign-in', signInEmail(context)], ['new device', newDeviceEmail(context)],
    ['password changed', passwordChangedEmail(context.at, 'reset link')], ['reset request', recoveryEmail('https://app.example/reset-password#token=abc', 20)],
  ])('%s email has branding, an event time, plain text and HTML', (_name, mail) => {
    expect(mail.subject).toMatch(/Qorvenz Tech/);
    for (const part of [mail.text, mail.html]) { expect(part).toContain('Qorvenz Tech'); expect(part).toMatch(/\d{2} \w{3} \d{4}, \d{2}:\d{2} UTC/); }
    expect(mail.html).toContain('<meta name="viewport"');
  });
  it('shows a coarse browser label, never the raw user agent', () => {
    const mail = signInEmail(context);
    expect(mail.text).toContain('Chrome on Windows');
    expect(mail.text + mail.html).not.toContain('Mozilla/5.0');
  });
  it('escapes HTML in every value', () => {
    expect(securityEmail({ subject: 's', heading: '<b>', intro: 'x', details: [['a', '<script>']], advice: 'y' }).html).not.toMatch(/<script>|<b>/);
  });
  it('never throws or rejects when delivery fails, and logs no address or provider detail', async () => {
    vi.stubEnv('SMTP_HOST', '127.0.0.1'); vi.stubEnv('SMTP_FROM', 'no-reply@example.test');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await expect(notify('member@example.com', signInEmail(context), 'login', () => Promise.reject(new Error('550 relay denied for member@example.com')))).resolves.toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/member@example.com|550/);
  });
  it('skips delivery when email is not configured', async () => {
    const send = vi.fn();
    await notify('member@example.com', signInEmail(context), 'login', send);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('account-level sign-in rate limit (email and username share one counter)', () => {
  // All supertest requests share one client IP, so each test stays under the separate per-IP cap of 20.
  const attempt = (app: ReturnType<typeof createApp>, identifier: string, secret = 'wrong-password') =>
    request(app).post('/api/v1/auth/login').send({ identifier, password: secret });
  const freshApp = () => { fakeUsers(); return createApp(new session.MemoryStore()); };
  afterEach(() => vi.useRealTimers());

  it('counts email, username and any casing as one account: 10 failures, then 429 for every identifier', async () => {
    const app = freshApp();
    const ids = [row.email, row.username, row.email.toUpperCase(), 'SITE.LEAD', ` ${row.username} `];
    for (let i = 0; i < 10; i++) expect((await attempt(app, ids[i % ids.length])).status).toBe(401);
    for (const id of [row.email, row.username, 'Site.Lead']) expect((await attempt(app, id, password)).status).toBe(429);
  });

  it('applies the same limit and the same responses to unknown accounts (no enumeration)', async () => {
    const [knownApp, unknownApp] = [freshApp(), freshApp()];
    const known: number[] = [], unknown: number[] = [];
    for (let i = 0; i < 11; i++) known.push((await attempt(knownApp, row.username)).status);
    for (let i = 0; i < 11; i++) unknown.push((await attempt(unknownApp, 'nobody.here')).status);
    expect(unknown).toEqual(known);
    expect(known).toEqual([...Array(10).fill(401), 429]);
    const [k, u] = [await attempt(knownApp, row.email), await attempt(unknownApp, 'nobody@example.com')];
    expect(u.body.error.message).toBe('Email, username or password is incorrect.'); // same generic answer as any wrong password
    expect(k.status).toBe(429); expect(u.status).toBe(401); // a different unknown identifier has its own fresh counter
  });

  it('cannot be bypassed by concurrent attempts', async () => {
    const app = freshApp();
    const statuses = (await Promise.all(Array.from({ length: 16 }, (_, i) => attempt(app, i % 2 ? row.email : row.username)))).map(r => r.status);
    expect(statuses.filter(s => s === 401)).toHaveLength(10);
    expect(statuses.filter(s => s === 429)).toHaveLength(6);
  });

  it('expires after the 15-minute window; the correct password then signs in (no permanent lockout)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = freshApp();
    for (let i = 0; i < 10; i++) await attempt(app, i % 2 ? row.email : row.username);
    expect((await attempt(app, row.username, password)).status).toBe(429);
    vi.setSystemTime(Date.now() + 14 * 60 * 1000);
    expect((await attempt(app, row.email, password)).status).toBe(429);
    vi.setSystemTime(Date.now() + 61 * 1000);
    expect((await attempt(app, row.username, password)).status).toBe(200);
  });

  it('keeps the independent per-IP limit of 20 attempts across different accounts', async () => {
    const app = freshApp();
    for (let i = 0; i < 20; i++) expect((await request(app).post('/api/v1/auth/login').send({ identifier: `user.${i}`, password: 'x' })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/login').send({ identifier: row.username, password })).status).toBe(429);
  });
});
