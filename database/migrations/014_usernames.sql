-- Sign-in by email or username. Usernames are optional, stored lower-case and never contain '@',
-- so an identifier with '@' is always an email and anything else is always a username.
-- depends-on: 001_sprint1_foundation.sql
ALTER TABLE users ADD COLUMN username TEXT,
  ADD CONSTRAINT users_username_format CHECK (username IS NULL OR username ~ '^[a-z0-9._-]{3,32}$');
CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username)) WHERE username IS NOT NULL;
