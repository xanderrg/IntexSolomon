-- Apply after migrate-field-sites.sql. Field-created projects are unpublished.
BEGIN;
-- Store a creation identifier so retrying an offline site request can reuse the existing project.
ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS field_creation_id uuid UNIQUE,
    ADD COLUMN IF NOT EXISTS project_description text,
    ADD COLUMN IF NOT EXISTS is_published boolean;
COMMIT;
