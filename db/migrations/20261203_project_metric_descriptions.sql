-- Add type-specific prompt text for the four metrics used by field staff.
-- Existing report values and legacy type links remain intact for old reports
-- and offline submissions. The app hides those retired metrics from new forms.
-- Apply 20261203_project_type_catalog_expand.sql first; this migration uses its
-- one-pillar-per-project-type relationship.

BEGIN;

-- Adjust the existing public.project_metrics schema for this migration.
ALTER TABLE public.project_metrics
    ADD COLUMN IF NOT EXISTS metric_description text NOT NULL DEFAULT '';

-- Populate public.metric_type using the rows or query defined below.
INSERT INTO public.metric_type (metric_type_name, metric_value_type)
SELECT new_metric.metric_type_name, new_metric.metric_value_type
FROM (VALUES ('Employee Count', 'integer'), ('Hours Contributed', 'numeric')) AS new_metric(metric_type_name, metric_value_type)
WHERE NOT EXISTS (
    SELECT 1 FROM public.metric_type AS existing
    WHERE lower(trim(existing.metric_type_name)) = lower(new_metric.metric_type_name)
);

-- Apply the backfill or correction to matching rows in public.project_metrics.
UPDATE public.project_metrics AS pm
SET metric_description = CASE
    WHEN lower(trim(p.pillar_name)) = 'job creation'
         AND lower(trim(mt.metric_type_name)) = 'employee count'
      THEN 'Current number of employees at this business.'
    WHEN lower(trim(p.pillar_name)) = 'job creation'
         AND lower(trim(mt.metric_type_name)) = 'monthly revenue'
      THEN 'Revenue for the latest full month (SBD).'
    WHEN lower(trim(p.pillar_name)) = 'education'
         AND lower(trim(mt.metric_type_name)) = 'people served'
      THEN 'Students registered through this project.'
    WHEN lower(trim(p.pillar_name)) = 'education'
         AND lower(trim(mt.metric_type_name)) = 'hours contributed'
      THEN 'Hours contributed to education through this project.'
    WHEN lower(trim(p.pillar_name)) = 'basic human needs'
         AND lower(trim(mt.metric_type_name)) = 'people served'
      THEN 'People served through this basic human needs project.'
    WHEN lower(trim(p.pillar_name)) = 'basic human needs'
         AND lower(trim(mt.metric_type_name)) = 'hours contributed'
      THEN 'Hours contributed to this basic human needs project.'
    ELSE pm.metric_description
END
FROM public.project_type AS t, public.pillars AS p, public.metric_type AS mt
WHERE t.project_type_id = pm.project_type_id
  AND p.pillar_id = t.pillar_id
  AND mt.metric_id = pm.metric_id
  AND COALESCE(pm.metric_description, '') = '';

INSERT INTO public.project_metrics (project_type_id, metric_id, metric_description)
SELECT t.project_type_id, mt.metric_id,
  CASE
    WHEN lower(trim(p.pillar_name)) = 'job creation' AND lower(trim(mt.metric_type_name)) = 'employee count'
      THEN 'Current number of employees at this business.'
    WHEN lower(trim(p.pillar_name)) = 'job creation' AND lower(trim(mt.metric_type_name)) = 'monthly revenue'
      THEN 'Revenue for the latest full month (SBD).'
    WHEN lower(trim(p.pillar_name)) = 'education' AND lower(trim(mt.metric_type_name)) = 'people served'
      THEN 'Students registered through this project.'
    WHEN lower(trim(p.pillar_name)) = 'education' AND lower(trim(mt.metric_type_name)) = 'hours contributed'
      THEN 'Hours contributed to education through this project.'
    WHEN lower(trim(p.pillar_name)) = 'basic human needs' AND lower(trim(mt.metric_type_name)) = 'people served'
      THEN 'People served through this basic human needs project.'
    ELSE 'Hours contributed to this basic human needs project.'
  END
FROM public.project_type AS t
JOIN public.pillars AS p ON p.pillar_id = t.pillar_id
JOIN public.metric_type AS mt ON
  (lower(trim(p.pillar_name)) = 'job creation' AND lower(trim(mt.metric_type_name)) IN ('employee count', 'monthly revenue'))
  OR (lower(trim(p.pillar_name)) IN ('education', 'basic human needs')
      AND lower(trim(mt.metric_type_name)) IN ('people served', 'hours contributed'))
ON CONFLICT (project_type_id, metric_id) DO NOTHING;

COMMIT;
