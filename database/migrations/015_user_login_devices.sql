-- Browsers a user has signed in from, for new-device sign-in alerts. A device is identified by a
-- random 256-bit value in an HttpOnly cookie; only its SHA-256 digest is stored. The digest is
-- globally unique, so one device record can never be shared by two users. Recognition only decides
-- whether to send an alert; it never replaces password authentication. No IP address or user agent is stored.
-- depends-on: 001_sprint1_foundation.sql
CREATE TABLE user_login_devices (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_digest CHAR(64) NOT NULL UNIQUE CHECK (device_digest ~ '^[0-9a-f]{64}$'),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  revoked_at TIMESTAMPTZ,
  CHECK (last_seen_at >= first_seen_at),
  CHECK (revoked_at IS NULL OR revoked_at >= first_seen_at)
);
CREATE INDEX user_login_devices_user_idx ON user_login_devices(user_id, last_seen_at DESC);
