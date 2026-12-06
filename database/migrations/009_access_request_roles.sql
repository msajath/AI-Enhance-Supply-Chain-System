-- Allow existing business roles to request an account, subject to Admin approval.
-- No accounts are created, activated, or assigned access by this migration.
ALTER TABLE access_requests DROP CONSTRAINT access_requests_role_valid;
ALTER TABLE access_requests ADD CONSTRAINT access_requests_role_valid CHECK (requested_role IN (
 'FLEET_MANAGER','WAREHOUSE_MANAGER','SUPPLY_CHAIN_MANAGER','PROCUREMENT_OFFICER',
 'LOGISTICS_COORDINATOR','PROJECT_MANAGER','SITE_STOREKEEPER','FINANCE_OFFICER',
 'DRIVER_OPERATOR','SUPPLIER_USER','AUDITOR','DRIVER'
));
