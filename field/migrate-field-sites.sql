-- Run after field/schema.sql and migrate-field-record-metrics.sql.
BEGIN;

-- Adjust the existing field_app.staff schema for this migration.
ALTER TABLE field_app.staff
    ADD COLUMN IF NOT EXISTS employee_id bigint REFERENCES public.employees (employee_id);

ALTER TABLE field_app.work
    ADD COLUMN IF NOT EXISTS project_id bigint REFERENCES public.projects (project_id),
    ADD COLUMN IF NOT EXISTS business_id bigint REFERENCES public.businesses (business_id);

-- Add the field_work_project index for the columns and conditions below.
CREATE UNIQUE INDEX IF NOT EXISTS field_work_project ON field_app.work (project_id);
CREATE UNIQUE INDEX IF NOT EXISTS field_work_business ON field_app.work (business_id);

ALTER TABLE public.businesses
    ADD COLUMN IF NOT EXISTS field_creation_id uuid UNIQUE;

COMMIT;
