import nodemailer from 'nodemailer';
import { logger } from '../../utils/logger';

export interface MailMessage { subject: string; text: string; html: string }
export interface SignInContext { at: Date; ipAddress?: string; userAgent?: string }

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** "11 Dec 2026, 02:15 UTC": one unambiguous timezone for every recipient. */
export function formatEventTime(at: Date): string {
  return at.toLocaleString('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' UTC';
}

/** Coarse "Chrome on Windows" label. The raw user agent is never put in an email. */
export function describeBrowser(userAgent = ''): string {
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /OPR\//.test(userAgent) ? 'Opera' : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Chrome\//.test(userAgent) ? 'Chrome' : /Safari\//.test(userAgent) ? 'Safari' : 'An unknown browser';
  const os = /Windows/.test(userAgent) ? 'Windows' : /Android/.test(userAgent) ? 'Android' : /iPhone|iPad/.test(userAgent) ? 'iOS'
    : /Mac OS X/.test(userAgent) ? 'macOS' : /Linux/.test(userAgent) ? 'Linux' : 'an unknown system';
  return `${browser} on ${os}`;
}

/**
 * Qorvenz Tech security email: table layout and inline styles so it renders in common mail clients,
 * with a plain-text part carrying the same content. Values are escaped; nothing secret is accepted.
 */
export function securityEmail(input: { subject: string; heading: string; intro: string; details: [string, string][]; advice: string; action?: { label: string; url: string } }): MailMessage {
  const rows = input.details.map(([label, value]) => `<tr><td style="padding:6px 0;color:#5b6168;font-size:14px;width:38%;vertical-align:top">${escapeHtml(label)}</td><td style="padding:6px 0;color:#14181b;font-size:14px;font-weight:600">${escapeHtml(value)}</td></tr>`).join('');
  const button = input.action ? `<p style="margin:24px 0"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;background:#14181b;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:600;font-size:15px">${escapeHtml(input.action.label)}</a></p>` : '';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f5;font-family:Segoe UI,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f4f5;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden">
<tr><td style="background:#14181b;padding:18px 28px"><span style="display:inline-block;background:#f5b301;color:#14181b;font-weight:800;padding:2px 8px;border-radius:4px;margin-right:8px">Q</span><span style="color:#ffffff;font-size:18px;font-weight:700">Qorvenz Tech</span></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-size:20px;color:#14181b">${escapeHtml(input.heading)}</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#2b3036">${escapeHtml(input.intro)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #e3e5e8;border-bottom:1px solid #e3e5e8;margin:0 0 18px">${rows}</table>
${button}
<p style="margin:0;font-size:14px;line-height:1.55;color:#2b3036">${escapeHtml(input.advice)}</p>
</td></tr>
<tr><td style="padding:18px 28px;background:#f8f9fa;color:#7a8087;font-size:12px;line-height:1.5">This is an automated security message from Qorvenz Tech. We never ask for your password by email. Do not reply to this message.</td></tr>
</table></td></tr></table></body></html>`;
  const text = ['QORVENZ TECH', '', input.heading, '', input.intro, '', ...input.details.map(([label, value]) => `${label}: ${value}`), ...(input.action ? ['', `${input.action.label}: ${input.action.url}`] : []), '', input.advice, '', 'This is an automated security message from Qorvenz Tech. We never ask for your password by email.'].join('\n');
  return { subject: input.subject, text, html };
}

const signInDetails = (context: SignInContext): [string, string][] => [
  ['Time', formatEventTime(context.at)],
  ['Browser', describeBrowser(context.userAgent)],
  ...(context.ipAddress ? [['IP address', context.ipAddress] as [string, string]] : []),
];
const notYou = 'If this was not you, reset your password immediately using "Forgot password" on the sign-in page and contact your system administrator.';

export const signInEmail = (context: SignInContext) => securityEmail({
  subject: 'New sign-in to your Qorvenz Tech account', heading: 'You signed in to Qorvenz Tech',
  intro: 'Your account was just used to sign in from a browser we recognise.', details: signInDetails(context), advice: notYou,
});
export const newDeviceEmail = (context: SignInContext) => securityEmail({
  subject: 'Sign-in from a new device - Qorvenz Tech', heading: 'New device sign-in',
  intro: 'Your account was used to sign in from a browser or device we have not seen before. A new browser profile or cleared cookies also appear as a new device.',
  details: signInDetails(context), advice: notYou,
});
export const passwordChangedEmail = (at: Date, how: 'reset link' | 'administrator') => securityEmail({
  subject: 'Your Qorvenz Tech password was changed', heading: 'Password changed',
  intro: how === 'reset link' ? 'The password for your account was changed using a password reset link. All existing sessions were signed out.' : 'An administrator set a new password for your account. All existing sessions were signed out.',
  details: [['Time', formatEventTime(at)], ['Method', how === 'reset link' ? 'Password reset link' : 'Administrator']],
  advice: 'If you did not make this change, contact your system administrator immediately.',
});

export const mailConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);

/** Sends one message through the configured SMTP server with bounded timeouts and no transport logging. */
export async function deliver(to: string, message: MailMessage): Promise<void> {
  if (!mailConfigured()) throw new Error('Email not configured');
  const secure = process.env.SMTP_SECURE === 'true';
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure,
    requireTLS: process.env.NODE_ENV === 'production' && !secure,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
    logger: false, debug: false,
  });
  try { await transport.sendMail({ from: process.env.SMTP_FROM, to, ...message }); }
  finally { transport.close(); }
}

/**
 * Fire-and-forget notification: never throws, never delays or reverses the operation it reports.
 * Skipped when email is not configured. Failures are logged without the address or provider detail.
 */
export function notify(to: string, message: MailMessage, event: string, send = deliver): Promise<void> {
  if (!mailConfigured()) return Promise.resolve();
  return send(to, message).catch(() => { logger.warn('Security notification not delivered', { event }); });
}
