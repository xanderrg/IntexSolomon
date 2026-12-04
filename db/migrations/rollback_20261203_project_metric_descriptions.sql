-- Roll back the 20261203 metric and project/business catalog migrations.
-- Requires the Aurora backup tables created immediately before the migrations.
-- If new reports now reference the added metric types, PostgreSQL will reject
-- their deletion and roll back this entire transaction without deleting data.

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.codex_backup_20261203_project_metrics') IS NULL
     OR to_regclass('public.codex_backup_20261203_metric_type') IS NULL
     OR to_regclass('public.codex_backup_20261203_project_type') IS NULL
     OR to_regclass('public.codex_backup_20261203_projects') IS NULL
     OR to_regclass('public.codex_backup_20261203_businesses') IS NULL THEN
    RAISE EXCEPTION 'Aurora rollback backup tables are missing; stopping';
  END IF;
END $$;

-- Remove only the public.project_metrics rows selected by this statement.
DELETE FROM public.project_metrics AS current
WHERE NOT EXISTS (
  SELECT 1
  FROM public.codex_backup_20261203_project_metrics AS original
  WHERE original.project_type_id = current.project_type_id
    AND original.metric_id = current.metric_id
);

-- Apply the backfill or correction to matching rows in public.project_metrics.
UPDATE public.project_metrics AS current
SET metric_description = original.metric_description
FROM public.codex_backup_20261203_project_metrics AS original
WHERE original.project_type_id = current.project_type_id
  AND original.metric_id = current.metric_id;

DELETE FROM public.metric_type AS current
WHERE NOT EXISTS (
  SELECT 1
  FROM public.codex_backup_20261203_metric_type AS original
  WHERE original.metric_id = current.metric_id
);

-- Adjust the existing public.project_metrics schema for this migration.
ALTER TABLE public.project_metrics
  DROP COLUMN IF EXISTS metric_description;

ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_type_pillar_fk;
ALTER TABLE public.businesses DROP CONSTRAINT IF EXISTS businesses_type_pillar_fk;
ALTER TABLE public.project_type DROP CONSTRAINT IF EXISTS project_type_id_pillar_id_unique;

UPDATE public.projects AS current
SET pillar_id = original.pillar_id
FROM public.codex_backup_20261203_projects AS original
WHERE original.project_id = current.project_id;

ALTER TABLE public.project_type
  DROP COLUMN IF EXISTS pillar_id,
  DROP COLUMN IF EXISTS project_type_description,
  DROP COLUMN IF EXISTS date_created;

ALTER TABLE public.businesses
  DROP COLUMN IF EXISTS project_type_id,
  DROP COLUMN IF EXISTS date_created;

ALTER TABLE public.projects DROP COLUMN IF EXISTS date_created;

COMMIT;
