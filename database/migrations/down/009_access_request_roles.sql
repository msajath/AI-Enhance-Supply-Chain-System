-- Refuse rollback if expanded-role requests exist. Never delete requests to force rollback.
ALTER TABLE access_requests DROP CONSTRAINT access_requests_role_valid;
ALTER TABLE access_requests ADD CONSTRAINT access_requests_role_valid
 CHECK (requested_role IN ('WAREHOUSE_MANAGER','FLEET_MANAGER','DRIVER'));
