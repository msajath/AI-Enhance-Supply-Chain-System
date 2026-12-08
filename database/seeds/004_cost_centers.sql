-- Migrations run before seeds on a new database, so copy the seeded codes here too.
-- Skips departments that already have a cost centre, so re-seeding keeps admin edits.
INSERT INTO cost_centers (organization_id, department_id, code, name)
SELECT d.organization_id, d.id, d.cost_center_code, d.name FROM departments d
WHERE d.cost_center_code IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM cost_centers c WHERE c.department_id = d.id)
ON CONFLICT (organization_id, code) DO NOTHING;
