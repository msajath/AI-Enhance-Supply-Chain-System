-- AESCS-51: suppliers start PENDING and need an independent approval.
-- depends-on: 008_procurement.sql
ALTER TABLE suppliers DROP CONSTRAINT suppliers_status_check;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_status_check
    CHECK (status IN ('PENDING','ACTIVE','REJECTED','SUSPENDED','INACTIVE')),
  ALTER COLUMN status SET DEFAULT 'PENDING',
  ADD COLUMN submitted_by uuid,
  ADD CONSTRAINT suppliers_submitted_by_fk
    FOREIGN KEY (submitted_by, organization_id) REFERENCES users (id, organization_id);

CREATE TABLE supplier_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  supplier_id uuid NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  reason text,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (supplier_id, organization_id) REFERENCES suppliers (id, organization_id),
  FOREIGN KEY (actor_id, organization_id) REFERENCES users (id, organization_id)
);
-- Reuses the append-only guard created in 007_procurement.sql.
CREATE TRIGGER immutable_supplier_history BEFORE UPDATE OR DELETE ON supplier_status_history
  FOR EACH ROW EXECUTE FUNCTION prevent_procurement_history_change();
