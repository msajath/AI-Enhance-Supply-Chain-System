-- AESCS-47: cost centre directory, linked to departments and warehouses.
-- depends-on: 002_core_org_structure.sql
CREATE TABLE cost_centers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  department_id uuid,
  code varchar(50) NOT NULL CHECK (length(trim(code)) > 0),
  name varchar(255) NOT NULL CHECK (length(trim(name)) > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code),
  UNIQUE (id, organization_id)
);
ALTER TABLE departments ADD CONSTRAINT departments_id_org_unique UNIQUE (id, organization_id);
ALTER TABLE cost_centers ADD CONSTRAINT cost_centers_department_fk
  FOREIGN KEY (department_id, organization_id) REFERENCES departments (id, organization_id);
ALTER TABLE warehouses ADD COLUMN cost_center_id uuid,
  ADD CONSTRAINT warehouses_cost_center_fk
  FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers (id, organization_id);

-- Copy the codes that already sit on departments.
INSERT INTO cost_centers (organization_id, department_id, code, name)
SELECT organization_id, id, cost_center_code, name FROM departments
WHERE cost_center_code IS NOT NULL;
