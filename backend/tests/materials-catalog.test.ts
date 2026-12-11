import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import session from 'express-session';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';
import { ROLES, PERMISSIONS, type Role } from '../src/auth/permissions';

// AESCS-49 server-side search, filter and pagination: contract, validation, SQL safety and RBAC.
const query = vi.spyOn(pool, 'query');
const org = 'a0000000-0000-0000-0000-000000000001';
const user = (role: Role) => ({ id: 'b0000000-0000-0000-0000-000000000001', organization_id: org, email: 'member@example.com', full_name: 'Test Member', is_active: true, auth_version: 0, role });
const token = jwt.sign({ sub: 'b0000000-0000-0000-0000-000000000001', av: 0 }, env.JWT_SECRET, { algorithm: 'HS256', issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: '5m' });
const result = (rows: unknown[]) => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });
const sqlCalls: { sql: string; params: unknown[] }[] = [];

function fakeDb(role: Role) {
  sqlCalls.length = 0;
  query.mockImplementation((async (text: unknown, params: unknown[] = []) => {
    const sql = String(text); sqlCalls.push({ sql, params });
    if (/FROM users/.test(sql)) return result([user(role)]);
    if (/count\(\*\)::int AS n FROM materials/.test(sql)) return result([{ n: 61 }]);
    if (/FROM materials WHERE/.test(sql)) return result([{ id: 'm1', code: 'S6-TEST-001', name: 'Cement', category: 'Cement', unit: 'bags', reorder_level: '0' }]);
    if (/FROM material_categories/.test(sql)) return result([{ name: 'Cement' }, { name: 'Empty category' }]);
    return result([]);
  }) as never);
}
const get = (role: Role, qs = '') => { fakeDb(role); return request(createApp(new session.MemoryStore())).get('/api/v1/procurement/catalog/materials' + qs).auth(token, { type: 'bearer' }); };
const materialQuery = () => sqlCalls.find(c => /SELECT id, code, name/.test(c.sql))!;

beforeEach(() => query.mockReset());

describe('GET /api/v1/procurement/catalog/materials', () => {
  it('returns one page, the filtered total and every organization category (including empty ones)', async () => {
    const res = await get('ADMIN', '?page=2&pageSize=25');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ rows: [expect.objectContaining({ code: 'S6-TEST-001' })], total: 61, page: 2, pageSize: 25, categories: ['Cement', 'Empty category'] });
    const { sql, params } = materialQuery();
    expect(sql).toMatch(/ORDER BY code, id LIMIT \$5 OFFSET \$6/); // deterministic order, no duplicates across pages
    expect(params).toEqual([org, '', '%%', '', 25, 25]);
  });

  it('scopes every query to the caller organization', async () => {
    await get('ADMIN', '?q=x');
    for (const c of sqlCalls.filter(c => /FROM material/.test(c.sql))) { expect(c.sql).toMatch(/organization_id=\$1/); expect(c.params[0]).toBe(org); }
  });

  it('trims the keyword, matches name or code case-insensitively, and binds special characters literally', async () => {
    await get('ADMIN', '?q=' + encodeURIComponent("  50%_off' OR 1=1;-- \\ ") + '&category=Cement');
    const { sql, params } = materialQuery();
    expect(sql).toMatch(/name ILIKE \$3 OR code ILIKE \$3/);
    expect(sql).not.toContain('OR 1=1');
    expect(params.slice(1, 4)).toEqual(["50%_off' OR 1=1;-- \\", "%50\\%\\_off' OR 1=1;-- \\\\%", 'Cement']);
  });

  it.each([['?page=0'], ['?page=-1'], ['?page=abc'], ['?page=1.5'], ['?pageSize=11'], ['?pageSize=1000'], ['?q=' + 'x'.repeat(101)]])('rejects invalid parameters %s with 400 and no data', async qs => {
    const res = await get('ADMIN', qs);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(sqlCalls.some(c => /FROM materials/.test(c.sql))).toBe(false);
  });

  it('defaults to page 1 of 10', async () => {
    await get('ADMIN');
    expect(materialQuery().params.slice(4)).toEqual([10, 0]);
  });

  const readers = ROLES.filter(r => PERMISSIONS[r].includes('catalog.read'));
  const others = ROLES.filter(r => !PERMISSIONS[r].includes('catalog.read'));
  it.each(readers)('%s holds catalog.read and can browse', async role => expect((await get(role)).status).toBe(200));
  it.each(others)('%s lacks catalog.read and is denied with 403 before any material query', async role => {
    const res = await get(role);
    expect(res.status).toBe(403);
    expect(sqlCalls.some(c => /FROM materials/.test(c.sql))).toBe(false);
  });

  it('requires authentication', async () => {
    fakeDb('ADMIN');
    expect((await request(createApp(new session.MemoryStore())).get('/api/v1/procurement/catalog/materials')).status).toBe(401);
  });
});
