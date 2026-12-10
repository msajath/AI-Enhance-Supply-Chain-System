import { z } from 'zod';

// Mirrors the users_username_format CHECK (migration 014). Usernames are stored lower-case and never
// contain '@', so a sign-in identifier with '@' is always an email and anything else a username.
export const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/;
export const normalizeUsername = (value: string) => value.trim().toLowerCase();

/** Optional username for user management: '' clears it, other values are normalised then validated. */
export const usernameField = z.preprocess(
  value => typeof value === 'string' ? (value.trim() === '' ? null : normalizeUsername(value)) : value,
  z.string().regex(USERNAME_PATTERN, 'Use 3-32 characters: letters, digits, periods, underscores or hyphens.').nullable(),
);
