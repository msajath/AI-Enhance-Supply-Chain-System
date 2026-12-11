-- Reverts 016_user_notification_preferences.sql.
ALTER TABLE users DROP COLUMN IF EXISTS notify_routine_sign_in;
