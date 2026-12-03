-- Apply after migrate-field-sites.sql. Field-created projects are unpublished.
BEGIN;
ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS field_creation_id uuid UNIQUE,
    ADD COLUMN IF NOT EXISTS project_description text,
    ADD COLUMN IF NOT EXISTS is_published boolean;
COMMIT;
