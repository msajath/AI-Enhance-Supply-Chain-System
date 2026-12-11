import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { pool } from '../src/config/database';

const notify = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock('../src/modules/auth/security-mail', async importOriginal => ({ ...(await importOriginal<object>()), notify: (...args: unknown[]) => notify(...args) }));
const { sendLoginNotice } = await import('../src/modules/auth/login-devices');

const query = vi.spyOn(pool, 'query');
const userId = 'b0000000-0000-0000-0000-000000000001';
const knownToken = 'k'.repeat(43);
const req = (cookie?: string) => ({ ip: '127.0.0.1', get: (h: string) => (h === 'Cookie' ? cookie : h === 'User-Agent' ? 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' : undefined) }) as unknown as Request;
const res = () => ({ cookie: vi.fn() }) as unknown as Response;
const subjects = () => notify.mock.calls.map(([, message]) => (message as { subject: string }).subject);

beforeEach(() => {
  notify.mockClear(); query.mockReset();
  // A device is recognised only when the presented cookie is the known one.
  query.mockImplementation((async (sql: unknown) => ({ rows: [], rowCount: String(sql).startsWith('UPDATE') && recognised ? 1 : 0 })) as never);
});
let recognised = false;

describe('sign-in notices honour the routine-notification preference (proposal 016)', () => {
  it('new device: always exactly one new-device alert, whatever the preference', async () => {
    for (const pref of [false, true]) {
      notify.mockClear(); recognised = false;
      await sendLoginNotice(req(), res(), userId, 'member@example.com', pref);
      expect(subjects()).toEqual(['Sign-in from a new device - Qorvenz Tech']);
    }
  });
  it('recognised device and routine notices off: no email', async () => {
    recognised = true;
    await sendLoginNotice(req('qz_device=' + knownToken), res(), userId, 'member@example.com', false);
    expect(notify).not.toHaveBeenCalled();
  });
  it('recognised device and routine notices on: exactly one sign-in notice, never also a new-device alert', async () => {
    recognised = true;
    await sendLoginNotice(req('qz_device=' + knownToken), res(), userId, 'member@example.com', true);
    expect(subjects()).toEqual(['New sign-in to your Qorvenz Tech account']);
  });
  it('a device bookkeeping failure never throws or fails the sign-in; with routine notices off nothing is sent', async () => {
    query.mockRejectedValue(new Error('db down'));
    await expect(sendLoginNotice(req(), res(), userId, 'member@example.com', false)).resolves.toBeUndefined();
    expect(subjects()).toEqual([]);
  });
});
