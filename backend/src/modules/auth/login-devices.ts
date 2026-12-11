import { randomBytes, createHash } from 'crypto';
import type { Request, Response } from 'express';
import { pool } from '../../config/database';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { newDeviceEmail, notify, signInEmail } from './security-mail';

// A device is a browser that holds this random cookie. Only the SHA-256 digest is stored.
// Recognition only decides whether to send a new-device alert; it never authenticates anyone.
export const DEVICE_COOKIE = 'qz_device';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const deviceCookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/api/v1/auth',
  maxAge: 400 * 24 * 60 * 60 * 1000, // browsers cap cookie lifetime at 400 days
};
export const deviceDigest = (token: string) => createHash('sha256').update(token).digest('hex');

/** Reads a well-formed device token from the Cookie header; anything else counts as no device. */
export function readDeviceToken(cookieHeader?: string): string | undefined {
  const match = cookieHeader?.match(/(?:^|;\s*)qz_device=([^;]*)/);
  return match && TOKEN.test(match[1]) ? match[1] : undefined;
}

/**
 * Records a successful password sign-in. A presented token counts only when it is active and
 * belongs to this same user; otherwise (no cookie, another user's token, revoked) a fresh random
 * token is issued, so one device record is never shared between users.
 */
export async function recordSignInDevice(userId: string, presented?: string): Promise<{ isNew: boolean; token?: string }> {
  if (presented) {
    const seen = await pool.query('UPDATE user_login_devices SET last_seen_at=clock_timestamp() WHERE device_digest=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id', [deviceDigest(presented), userId]);
    if (seen.rowCount) return { isNew: false };
  }
  const token = randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO user_login_devices (user_id, device_digest) VALUES ($1,$2)', [userId, deviceDigest(token)]);
  return { isNew: true, token };
}

/**
 * After a successful sign-in, sends at most one email: the new-device alert for an unrecognised browser
 * (always), or the routine sign-in notice for a recognised one when the user opted in.
 * Neither device bookkeeping nor delivery can fail the sign-in.
 */
export async function sendLoginNotice(req: Request, res: Response, userId: string, email: string, notifyRoutine = false) {
  const context = { at: new Date(), ipAddress: req.ip, userAgent: req.get('User-Agent') };
  let isNew = false;
  try {
    const device = await recordSignInDevice(userId, readDeviceToken(req.get('Cookie')));
    isNew = device.isNew;
    if (device.token) res.cookie(DEVICE_COOKIE, device.token, deviceCookieOptions);
  } catch (error) {
    logger.warn('Unable to record sign-in device', { error: (error as Error).message });
  }
  if (isNew) void notify(email, newDeviceEmail(context), 'new-device');
  else if (notifyRoutine) void notify(email, signInEmail(context), 'login');
}

export async function listDevices(userId: string, presented?: string) {
  const current = presented ? deviceDigest(presented) : '';
  const rows = (await pool.query('SELECT id, first_seen_at, last_seen_at, revoked_at, device_digest=$2 AS current FROM user_login_devices WHERE user_id=$1 ORDER BY last_seen_at DESC LIMIT 50', [userId, current])).rows;
  return rows.map(({ id, first_seen_at, last_seen_at, revoked_at, current: isCurrent }) => ({ id: String(id), first_seen_at, last_seen_at, revoked_at, current: isCurrent }));
}

/** Revokes one of the user's own devices; another user's device id is reported as not found. */
export async function revokeDevice(userId: string, id: string): Promise<boolean> {
  if (!/^\d{1,18}$/.test(id)) return false;
  const result = await pool.query('UPDATE user_login_devices SET revoked_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL', [id, userId]);
  return Boolean(result.rowCount);
}
