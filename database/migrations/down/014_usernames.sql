DROP INDEX users_username_lower_key;
ALTER TABLE users DROP CONSTRAINT users_username_format, DROP COLUMN username;
