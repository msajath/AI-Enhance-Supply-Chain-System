ALTER TABLE warehouses DROP CONSTRAINT warehouses_cost_center_fk, DROP COLUMN cost_center_id;
DROP TABLE cost_centers;
ALTER TABLE departments DROP CONSTRAINT departments_id_org_unique;
