import { createPasswordResetRouter } from '../modules/auth/password-reset';
import { listDevices, readDeviceToken, revokeDevice, sendLoginNotice } from '../modules/auth/login-devices';
import { USERNAME_PATTERN } from '../auth/username';
import { Router, type Request, type Response } from 'express';
import type session from 'express-session';
import { compare, hash, hashSync } from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { invalidFields } from '../middleware/validationError';
import { randomBytes } from 'crypto';
import jwt, { JwtPayload, SignOptions } from 'jsonwebtoken';
import { pool } from '../config/database';
import { createDefaultSessionStore, createSessionMiddleware, SESSION_COOKIE_NAME as cookieName, sessionCookie as cookie } from '../middleware/session';
import { bearerToken, jwtAuthError, verifyAccessToken } from '../middleware/authenticate';
import { logger } from '../utils/logger';
import { allowedBrowserOrigins, env } from '../config/env';
import { ApiResponse } from '../utils/apiResponse';

import { ROLES, ROLE_LABELS, PERMISSIONS, DASHBOARD_PREFIX, isRole } from '../auth/permissions';

const dummyHash = hashSync(randomBytes(32).toString('hex'), 12);
const roleNames: Record<string, string> = ROLE_LABELS;
const roleCodeSchema = z.enum(ROLES);
// `identifier` is an email (contains '@') or a username; the original `email` field is still accepted.
const credentialsSchema = z.object({
  identifier: z.string().trim().min(1).max(255).optional(),
  email: z.string().trim().min(1).max(255).optional(),
  password: z.string().min(1).max(72).refine(value => Buffer.byteLength(value, 'utf8') <= 72),
  // Optional portal the user is signing in to. The database role is always authoritative.
  role: roleCodeSchema.optional(),
}).strict()
  .transform(({ identifier, email, ...rest }) => ({ ...rest, identifier: (identifier ?? email ?? '').trim().toLowerCase() }))
  .refine(v => v.identifier.includes('@') ? z.string().email().safeParse(v.identifier).success : USERNAME_PATTERN.test(v.identifier), { path: ['identifier'], message: 'Enter a valid email or username.' });
/** Login identifier for rate limiting and lookup: same normalisation as the schema. */
const loginIdentifier = (body: { identifier?: unknown; email?: unknown } | undefined) => {
  const value = body?.identifier ?? body?.email;
  return typeof value === 'string' ? value.trim().toLowerCase() : undefined;
};
type LoginUser = { id: string; email: string; username: string | null; password_hash: string; full_name: string; role: string; is_active: boolean; auth_version: number | null; organization_id: string | null; notify_routine_sign_in: boolean };
type LoginLookup = { identifier: string; row: LoginUser | undefined };
/** Finds the account for a normalised identifier: an email when it contains '@', otherwise a username. */
async function findLoginUser(identifier: string): Promise<LoginUser | undefined> {
  const result = await pool.query(`SELECT id, email, username, password_hash, full_name, role, is_active, auth_version, organization_id, notify_routine_sign_in FROM users WHERE ${identifier.includes('@') ? 'lower(email)' : 'lower(username)'} = $1 LIMIT 1`, [identifier]);
  return result.rows[0];
}
/** Rate-limit key for one account. Looks the account up once and leaves the result for the login handler. */
async function loginAccountKey(req: Request, res: Response): Promise<string> {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) return 'login-identifier:' + loginIdentifier(req.body);
  const { identifier } = parsed.data;
  try {
    const row = await findLoginUser(identifier);
    res.locals.loginLookup = { identifier, row } satisfies LoginLookup;
    return row ? 'login-user:' + row.id : 'login-identifier:' + identifier;
  } catch {
    return 'login-identifier:' + identifier; // the handler retries the lookup and reports the outage
  }
}
const accessRequestSchema = z.object({
  fullName: z.string().trim().min(1).max(255),
  email: z.string().trim().email().max(255).transform(value => value.toLowerCase()),
  organizationCode: z.string().trim().min(1).max(50),
  // Admin accounts can never be requested from the public form.
  requestedRole: roleCodeSchema.refine(role => role !== 'ADMIN', 'Admin accounts must be provisioned by an administrator.'),
  password: z.string().min(12).max(72).refine(value => Buffer.byteLength(value, 'utf8') <= 72),
}).strict();
const jwtSignOptions: SignOptions = {
  algorithm: 'HS256',
  expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  issuer: env.JWT_ISSUER,
  audience: env.JWT_AUDIENCE,
};

// Audit events are best-effort: a logging failure must never block sign in.
async function recordAuthEvent(actorId: string, eventType: string, metadata: Record<string, unknown>) {
  try {
    await pool.query('INSERT INTO system_audit_logs (actor_id, event_type, module, metadata) VALUES ($1, $2, $3, $4)', [actorId, eventType, 'auth', JSON.stringify(metadata)]);
  } catch (error) {
    logger.warn('Unable to record auth audit event', { eventType, error: (error as Error).message });
  }
}

function publicUser(row: { id: string; email: string; username?: string | null; full_name: string; role: string }) {
  return { id: row.id, email: row.email, username: row.username ?? null, full_name: row.full_name, role: roleNames[row.role], roleCode: row.role, roles: [row.role], permissions: isRole(row.role) ? PERMISSIONS[row.role] : [], dashboard: isRole(row.role) ? '/' + DASHBOARD_PREFIX[row.role] + '/dashboard' : null };
}

async function findActiveUserByVersion(userId: string, expectedVersion: number) {
  const result = await pool.query('SELECT id, email, username, full_name, role, is_active, auth_version FROM users WHERE id = $1', [userId]);
  const row = result.rows[0];
  const role = row && isRole(row.role) && roleNames[row.role];
  return row?.is_active && role && (row.auth_version ?? 0) === expectedVersion ? row : undefined;
}

export function createAuthRouter(store?: session.Store) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // PostgreSQL sessions survive API restarts; tests may inject an isolated store.
  router.use(createSessionMiddleware(store ?? createDefaultSessionStore()));
  router.use((req, res, next) => {
    if (req.method === 'POST') {
      const origin = req.get('Origin');
      if (req.get('Sec-Fetch-Site') === 'cross-site' || origin && !allowedBrowserOrigins.includes(origin)) {
        res.status(403).json(ApiResponse.error('Request origin is not allowed.', 'FORBIDDEN')); return;
      }
    }
    next();
  });
  router.use(createPasswordResetRouter());
  const tooManySignIns = ApiResponse.error('Too many sign-in attempts. Please try again later.', 'RATE_LIMITED');
  // Per IP: caps how fast one client can try any accounts.
  const loginLimitPerIp = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: tooManySignIns });
  // Per account: caps password guessing against one account spread across many IPs. The key is the
  // resolved user id, so email and username share one counter; unknown identifiers get their own
  // counter with the same limit, so responses never reveal whether an account exists.
  // Only failed attempts count, and the window expires, so this is never a permanent lockout.
  const loginLimitPerAccount = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: tooManySignIns,
    skipSuccessfulRequests: true,
    skip: req => loginIdentifier(req.body) === undefined,
    keyGenerator: loginAccountKey,
  });
  router.post('/login', loginLimitPerIp, loginLimitPerAccount, async (req, res) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(invalidFields(parsed.error, 'Enter a valid email or username and password.')); return; }
    try {
      const { identifier } = parsed.data;
      const lookup = res.locals.loginLookup as LoginLookup | undefined;
      const row = lookup?.identifier === identifier ? lookup.row : await findLoginUser(identifier);
      // Always perform a password hash comparison, including for unknown accounts.
      const matches = await compare(parsed.data.password, row?.password_hash ?? dummyHash);
      const role = row && isRole(row.role) && roleNames[row.role];
      if (!matches || !row?.is_active || !role) {
        res.status(401).json(ApiResponse.error('Email, username or password is incorrect.', 'INVALID_CREDENTIALS')); return;
      }
      // Role-based login: the selected portal must match the account's assigned role.
      if (parsed.data.role && parsed.data.role !== row.role) {
        res.status(403).json(ApiResponse.error(`This account does not have ${roleNames[parsed.data.role]} access.`, 'ROLE_MISMATCH')); return;
      }
      // Every protected route refuses an account with no company, so do not start a session for one.
      if (!row.organization_id) {
        res.status(403).json(ApiResponse.error('Your account is not assigned to a company.', 'FORBIDDEN')); return;
      }
      await new Promise<void>((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
      req.session.userId = row.id;
      req.session.authVersion = row.auth_version ?? 0;
      await new Promise<void>((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
      await recordAuthEvent(row.id, 'USER_LOGIN', { role: row.role });
      // Runs only after the password check and session start; it only chooses which notice to send.
      await sendLoginNotice(req, res, row.id, row.email, row.notify_routine_sign_in === true);
      const accessToken = jwt.sign({ sub: row.id, av: row.auth_version ?? 0 }, env.JWT_SECRET, jwtSignOptions);
      const tokenPayload = jwt.decode(accessToken) as JwtPayload;
      res.json(ApiResponse.success({
        accessToken,
        tokenType: 'Bearer',
        expiresIn: (tokenPayload.exp ?? 0) - (tokenPayload.iat ?? 0),
        user: publicUser(row),
      }, 'Login successful'));
    } catch { res.status(503).json(ApiResponse.error('Sign-in service is unavailable. Please try again later.', 'AUTH_UNAVAILABLE')); }
  });
  router.post('/signup', (_req,res) => { res.status(403).json(ApiResponse.error('Accounts must be provisioned by an administrator.', 'FORBIDDEN')); });
  // Public "Request an account" form. A request grants nothing: an administrator of the
  // company must approve it (Admin > Access requests). Problems are reported clearly
  // (unknown company code, existing account, request already waiting) so people are not
  // told "sent" when nothing reached the administrator. The rate limit keeps this from
  // being used to test many emails.
  router.post('/access-requests', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: ApiResponse.error('Too many requests. Please try again in 15 minutes.', 'RATE_LIMITED') }), async (req, res) => {
    const parsed = accessRequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(invalidFields(parsed.error, 'Check your name, email, company code, role and password (at least 12 characters).')); return; }
    const v = parsed.data;
    try {
      const org = (await pool.query('SELECT id FROM organizations WHERE upper(code) = upper($1) LIMIT 1', [v.organizationCode])).rows[0];
      if (!org) { res.status(404).json(ApiResponse.error('We could not find that company code. Check it with your administrator.', 'COMPANY_NOT_FOUND')); return; }
      if ((await pool.query('SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1', [v.email])).rowCount) {
        res.status(409).json(ApiResponse.error('An account with this email already exists. Sign in instead, or ask your administrator to reset the password.', 'ACCOUNT_EXISTS')); return;
      }
      const passwordHash = await hash(v.password, 12);
      const created = await pool.query(
        `INSERT INTO access_requests (organization_id, email, full_name, requested_role, password_hash)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
        [org.id, v.email, v.fullName, v.requestedRole, passwordHash]);
      if (!created.rowCount) { res.status(409).json(ApiResponse.error('You already have a request waiting for approval. Your administrator will review it.', 'REQUEST_PENDING')); return; }
      try {
        await pool.query('INSERT INTO system_audit_logs (actor_id, event_type, module, metadata) VALUES (NULL, $1, $2, $3)',
          ['ACCESS_REQUESTED', 'auth', JSON.stringify({ organization_id: org.id, request_id: created.rows[0].id, requested_role: v.requestedRole })]);
      } catch (error) { logger.warn('Unable to record access request audit event', { error: (error as Error).message }); }
      res.status(202).json(ApiResponse.success(null, 'Your request has been sent to your administrator.'));
    } catch (error) {
      logger.error('Access request failed', { error: (error as Error).message });
      res.status(503).json(ApiResponse.error('The request service is unavailable. Please try again later.', 'AUTH_UNAVAILABLE'));
    }
  });
  router.get(['/session', '/me'], async (req, res) => {
    const token = bearerToken(req);
    if (token !== undefined) {
      let verified: { userId?: string; authVersion: number };
      try {
        verified = verifyAccessToken(token);
      } catch (error) {
        const mapped = jwtAuthError(error);
        res.status(401).json(ApiResponse.error(mapped.message, mapped.code));
        return;
      }
      if (!verified.userId) {
        res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED'));
        return;
      }
      try {
        const row = await findActiveUserByVersion(verified.userId, verified.authVersion);
        if (!row) {
          res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED'));
          return;
        }
        res.json(ApiResponse.success({ user: publicUser(row) }));
      } catch {
        res.status(503).json(ApiResponse.error('Session service is unavailable.', 'AUTH_UNAVAILABLE'));
      }
      return;
    }

    if (!req.session.userId) { res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED')); return; }
    try {
      const row = await findActiveUserByVersion(req.session.userId, req.session.authVersion ?? 0);
      if (!row) {
        await new Promise<void>((resolve, reject) => req.session.destroy(error => error ? reject(error) : resolve()));
        res.clearCookie(cookieName, { path: cookie.path, httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite });
        res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED')); return;
      }
      res.json(ApiResponse.success({ user: publicUser(row) }));
    } catch { res.status(503).json(ApiResponse.error('Session service is unavailable.', 'AUTH_UNAVAILABLE')); }
  });
  // The signed-in user's own sign-in devices. Session cookie only; ids of other users' devices are not found.
  const sessionUser = async (req: import('express').Request) => req.session.userId ? findActiveUserByVersion(req.session.userId, req.session.authVersion ?? 0) : undefined;
  router.get('/devices', async (req, res) => {
    try {
      const row = await sessionUser(req);
      if (!row) { res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED')); return; }
      res.json(ApiResponse.success({ rows: await listDevices(row.id, readDeviceToken(req.get('Cookie'))) }));
    } catch { res.status(503).json(ApiResponse.error('Session service is unavailable.', 'AUTH_UNAVAILABLE')); }
  });
  router.post('/devices/:id/revoke', async (req, res) => {
    try {
      const row = await sessionUser(req);
      if (!row) { res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED')); return; }
      if (!await revokeDevice(row.id, req.params.id)) { res.status(404).json(ApiResponse.error('Device not found.', 'NOT_FOUND')); return; }
      await recordAuthEvent(row.id, 'LOGIN_DEVICE_REVOKED', {});
      res.json(ApiResponse.success(null, 'Device revoked.'));
    } catch { res.status(503).json(ApiResponse.error('Session service is unavailable.', 'AUTH_UNAVAILABLE')); }
  });
  router.post('/logout', async (req, res) => {
    const token = bearerToken(req);
    let verifiedBearer: { userId: string; authVersion: number } | undefined;
    if (token !== undefined) {
      try {
        const verified = verifyAccessToken(token);
        if (!verified.userId) {
          res.status(401).json(ApiResponse.error('Authentication required.', 'INVALID_TOKEN'));
          return;
        }
        verifiedBearer = { userId: verified.userId, authVersion: verified.authVersion };
      } catch (error) {
        const mapped = jwtAuthError(error);
        res.status(401).json(ApiResponse.error(mapped.message, mapped.code));
        return;
      }
    }
    try {
      let userId = req.session.userId;
      if (verifiedBearer) {
        const activeUser = await findActiveUserByVersion(verifiedBearer.userId, verifiedBearer.authVersion);
        if (!activeUser) {
          res.status(401).json(ApiResponse.error('Authentication required.', 'UNAUTHENTICATED'));
          return;
        }
        userId = activeUser.id;
      }
      if (userId) await pool.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [userId]);
    } catch {
      res.status(503).json(ApiResponse.error('Unable to sign out. Please try again.', 'AUTH_UNAVAILABLE'));
      return;
    }
    req.session.destroy(error => {
      if (error) { res.status(503).json(ApiResponse.error('Unable to sign out. Please try again.', 'AUTH_UNAVAILABLE')); return; }
      res.clearCookie(cookieName, { path: cookie.path, httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite });
      res.json(ApiResponse.success(null, 'Signed out'));
    });
  });
  // Session-store failures must never expose implementation details.
  router.use((_error: unknown, _req: import('express').Request, res: import('express').Response, _next: import('express').NextFunction) => {
    res.status(503).json(ApiResponse.error('Authentication service is unavailable.', 'AUTH_UNAVAILABLE'));
  });
  return router;
}
