-- PROPOSAL (not applied anywhere shared): per-user choice for routine sign-in emails.
-- Additive and backward compatible. New-device alerts, reset emails and password-change
-- confirmations are not affected and are always sent.
-- Default false: routine "you signed in" emails become opt-in; new-device alerts still cover
-- sign-ins from unrecognised browsers.
ALTER TABLE users ADD COLUMN notify_routine_sign_in BOOLEAN NOT NULL DEFAULT false;
