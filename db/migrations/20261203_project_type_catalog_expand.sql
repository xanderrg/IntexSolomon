-- Phase 1: additive schema and backfill for the project/business catalog.
-- Apply before deploying code that uses these new columns. This phase keeps
-- field_record.project_type_id so the currently deployed app remains compatible.
-- Existing chosen dates remain NULL rather than guessing from created_at.

BEGIN;

-- Adjust the existing public.project_type schema for this migration.
ALTER TABLE public.project_type
    ADD COLUMN IF NOT EXISTS project_type_description text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS pillar_id bigint REFERENCES public.pillars (pillar_id),
    ADD COLUMN IF NOT EXISTS date_created date;

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS date_created date;

ALTER TABLE public.businesses
    ADD COLUMN IF NOT EXISTS project_type_id bigint
        REFERENCES public.project_type (project_type_id),
    ADD COLUMN IF NOT EXISTS date_created date;

DO $migration$
DECLARE
    education_id bigint;
    basic_human_needs_id bigint;
    job_creation_id bigint;
    business_type_id bigint;
BEGIN
    SELECT pillar_id INTO education_id FROM public.pillars WHERE lower(pillar_name) = 'education';
    SELECT pillar_id INTO basic_human_needs_id FROM public.pillars WHERE lower(pillar_name) = 'basic human needs';
    SELECT pillar_id INTO job_creation_id FROM public.pillars WHERE lower(pillar_name) = 'job creation';
    SELECT project_type_id INTO business_type_id FROM public.project_type WHERE lower(project_type_name) = 'business';

    IF education_id IS NULL OR basic_human_needs_id IS NULL OR job_creation_id IS NULL OR business_type_id IS NULL THEN
        RAISE EXCEPTION 'Expected three pillars and the existing Business project type before migration';
    END IF;

    UPDATE public.project_type
    SET pillar_id = CASE lower(project_type_name)
        WHEN 'school fee support' THEN education_id
        WHEN 'wash station' THEN basic_human_needs_id
        WHEN 'business' THEN job_creation_id
        ELSE pillar_id
    END
    WHERE pillar_id IS NULL;

    IF EXISTS (SELECT 1 FROM public.project_type WHERE pillar_id IS NULL) THEN
        RAISE EXCEPTION 'Assign a pillar to every project type before migration';
    END IF;

    UPDATE public.projects AS project
    SET pillar_id = type.pillar_id
    FROM public.project_type AS type
    WHERE type.project_type_id = project.project_type_id AND project.pillar_id IS NULL;

    UPDATE public.businesses
    SET project_type_id = business_type_id
    WHERE project_type_id IS NULL;
END
$migration$;

ALTER TABLE public.project_type ALTER COLUMN pillar_id SET NOT NULL;

DO $constraints$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_type_id_pillar_id_unique'
                   AND conrelid = 'public.project_type'::regclass) THEN
        ALTER TABLE public.project_type ADD CONSTRAINT project_type_id_pillar_id_unique
            UNIQUE (project_type_id, pillar_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_type_pillar_fk'
                   AND conrelid = 'public.projects'::regclass) THEN
        ALTER TABLE public.projects ADD CONSTRAINT projects_type_pillar_fk
            FOREIGN KEY (project_type_id, pillar_id)
            REFERENCES public.project_type (project_type_id, pillar_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'businesses_type_pillar_fk'
                   AND conrelid = 'public.businesses'::regclass) THEN
        ALTER TABLE public.businesses ADD CONSTRAINT businesses_type_pillar_fk
            FOREIGN KEY (project_type_id, pillar_id)
            REFERENCES public.project_type (project_type_id, pillar_id);
    END IF;
END
$constraints$;

COMMIT;
