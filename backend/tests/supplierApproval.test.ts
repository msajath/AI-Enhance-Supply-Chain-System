import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { pool, withTransaction } from '../src/config/database';
import { createProcurementRouter } from '../src/routes/procurement.routes';
import { ROLES, hasPermission, type Role } from '../src/auth/permissions';

vi.mock('../src/config/database', () => ({ pool: { query: vi.fn() }, withTransaction: vi.fn() }));

const query = vi.mocked(pool.query);
const org = 'a0000000-0000-4000-8000-000000000001';
const caller = 'b0000000-0000-4000-8000-000000000001';
const other = 'b0000000-0000-4000-8000-000000000002';
const id = 'e0000000-0000-4000-8000-000000000001';
const input = { code: 'S1', name: 'Lanka Steel', contact_person: 'A', email: 'a@example.test', phone: '077' };
const result = (rows: unknown[]) => ({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });

function app(role: Role) {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    req.auth = { userId: caller, organizationId: org, email: 'test@example.test', role };
    next();
  });
  server.use('/procurement', createProcurementRouter());
  return server;
}
const act = (role: Role, action: string, body: object = {}) =>
  request(app(role)).post(`/procurement/suppliers/${id}/${action}`).send(body);
const stored = (status: string, submitted_by: string | null = other) =>
  query.mockImplementation((async (sql: string) =>
    result(String(sql).startsWith('SELECT * FROM suppliers') ? [{ id, status, submitted_by }] : [{ id }])) as never);
const calls = (start: string) => query.mock.calls.filter(([sql]) => String(sql).startsWith(start)) as unknown as [string, unknown[]][];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(withTransaction).mockImplementation(async (callback) => callback({ query } as never));
});

describe('AESCS-51 supplier approval', () => {
  it('lets only the supply chain manager approve, separately from managing suppliers', () => {
    expect(ROLES.filter((role) => hasPermission(role, 'supplier.approve'))).toEqual(['SUPPLY_CHAIN_MANAGER']);
    expect(hasPermission('SUPPLY_CHAIN_MANAGER', 'supplier.manage')).toBe(false);
  });

  it('records who submitted a new supplier and leaves the status to the database default', async () => {
    query.mockResolvedValue(result([{ id }]) as never);
    expect((await request(app('PROCUREMENT_OFFICER')).post('/procurement/suppliers').send(input)).status).toBe(201);
    const [sql, values] = calls('INSERT INTO suppliers')[0];
    expect(sql).toContain('submitted_by');
    expect(sql).not.toContain('status');
    expect(values).toContain(caller);
  });

  it('refuses a status sent when creating or editing', async () => {
    const server = app('PROCUREMENT_OFFICER');
    expect((await request(server).post('/procurement/suppliers').send({ ...input, status: 'ACTIVE' })).status).toBe(400);
    expect((await request(server).patch('/procurement/suppliers/' + id).send({ status: 'ACTIVE' })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['SUPPLY_CHAIN_MANAGER', 'approve', 'PENDING', 'ACTIVE'],
    ['SUPPLY_CHAIN_MANAGER', 'reject', 'PENDING', 'REJECTED'],
    ['SUPPLY_CHAIN_MANAGER', 'suspend', 'ACTIVE', 'SUSPENDED'],
    ['SUPPLY_CHAIN_MANAGER', 'reactivate', 'SUSPENDED', 'ACTIVE'],
    ['SUPPLY_CHAIN_MANAGER', 'reactivate', 'INACTIVE', 'ACTIVE'],
    ['PROCUREMENT_OFFICER', 'deactivate', 'ACTIVE', 'INACTIVE'],
    ['PROCUREMENT_OFFICER', 'resubmit', 'REJECTED', 'PENDING'],
  ] as const)('%s can %s a %s supplier, with history and audit', async (role, action, from, to) => {
    stored(from);
    expect((await act(role, action, { reason: 'Checked' })).status).toBe(200);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(calls('UPDATE suppliers')[0][1]).toEqual([id, org, to, action === 'resubmit' ? caller : other]);
    expect(calls('INSERT INTO supplier_status_history')[0][1]).toEqual([org, id, from, to, 'Checked', caller]);
    expect(calls('INSERT INTO system_audit_logs')[0][1]).toContain('SUPPLIER_' + action.toUpperCase());
  });

  it.each([
    ['SUPPLY_CHAIN_MANAGER', 'approve', 'ACTIVE'],
    ['SUPPLY_CHAIN_MANAGER', 'approve', 'REJECTED'],
    ['SUPPLY_CHAIN_MANAGER', 'reactivate', 'PENDING'],
    ['PROCUREMENT_OFFICER', 'resubmit', 'SUSPENDED'],
  ] as const)('stops %s using %s on a %s supplier', async (role, action, from) => {
    stored(from);
    expect((await act(role, action)).status).toBe(409);
    expect(calls('UPDATE')).toEqual([]);
  });

  it.each(['approve', 'reject', 'suspend', 'reactivate'])('denies %s to a procurement officer', async (action) => {
    query.mockResolvedValue(result([]) as never);
    expect((await act('PROCUREMENT_OFFICER', action, { reason: 'x' })).status).toBe(403);
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it.each(['approve', 'reject'])('stops people from using %s on a supplier they submitted', async (action) => {
    stored('PENDING', caller);
    expect((await act('SUPPLY_CHAIN_MANAGER', action, { reason: 'x' })).status).toBe(403);
    expect(calls('UPDATE')).toEqual([]);
  });

  it.each([['SUPPLY_CHAIN_MANAGER', 'reject'], ['SUPPLY_CHAIN_MANAGER', 'suspend'], ['PROCUREMENT_OFFICER', 'deactivate']] as const)(
    '%s needs a reason to %s', async (role, action) => {
      expect((await act(role, action, { reason: '  ' })).status).toBe(400);
      expect(withTransaction).not.toHaveBeenCalled();
    });

  it('returns 404 for a supplier outside the company', async () => {
    query.mockResolvedValue(result([]) as never);
    expect((await act('SUPPLY_CHAIN_MANAGER', 'approve')).status).toBe(404);
  });

  it('limits history to the caller company', async () => {
    query.mockResolvedValue(result([]) as never);
    expect((await request(app('AUDITOR')).get(`/procurement/suppliers/${id}/history`)).status).toBe(200);
    expect(query.mock.calls[0][1]).toEqual([id, org]);
  });
});
