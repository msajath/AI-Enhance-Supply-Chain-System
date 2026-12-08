-- Removes the approval history. PENDING and REJECTED suppliers become INACTIVE,
-- because the older schema would otherwise have no way to keep them unusable.
DROP TABLE supplier_status_history;
ALTER TABLE suppliers DROP CONSTRAINT suppliers_status_check;
UPDATE suppliers SET status = 'INACTIVE' WHERE status IN ('PENDING', 'REJECTED');
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_status_check CHECK (status IN ('ACTIVE','INACTIVE','SUSPENDED')),
  ALTER COLUMN status SET DEFAULT 'ACTIVE',
  DROP CONSTRAINT suppliers_submitted_by_fk,
  DROP COLUMN submitted_by;
