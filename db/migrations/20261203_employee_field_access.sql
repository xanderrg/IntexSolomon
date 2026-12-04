-- Run once against Aurora after the field sites migration, before deploying
-- employee-based field login. Leave the old staff table in place during rollout.
BEGIN;

-- Adjust the existing field_app.staff schema for this migration.
ALTER TABLE field_app.staff ALTER COLUMN field_access SET DEFAULT true;
-- Apply the backfill or correction to matching rows in field_app.staff.
UPDATE field_app.staff SET field_access = true;

ALTER TABLE public.employees
    ADD COLUMN IF NOT EXISTS cognito_sub text,
    ADD COLUMN field_access boolean NOT NULL DEFAULT true,
    ADD COLUMN field_active boolean NOT NULL DEFAULT true,
    ADD COLUMN field_display_name text;

-- Fill missing identities only when an existing staff row identifies its employee.
UPDATE public.employees AS e
SET cognito_sub = s.subject
FROM field_app.staff AS s
WHERE e.employee_id = s.employee_id
  AND e.cognito_sub IS NULL
  AND (SELECT count(*) FROM field_app.staff WHERE employee_id = e.employee_id) = 1;

-- Add the employees_field_cognito_sub_uidx index for the columns and conditions below.
CREATE UNIQUE INDEX IF NOT EXISTS employees_field_cognito_sub_uidx
    ON public.employees (cognito_sub);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM field_app.staff AS s
        LEFT JOIN public.employees AS e ON e.cognito_sub = s.subject
        WHERE e.employee_id IS NULL
           OR (s.employee_id IS NOT NULL AND s.employee_id <> e.employee_id)
    ) THEN
        RAISE EXCEPTION 'Link every field_app.staff subject to its matching employee before migrating.';
    END IF;
END $$;

UPDATE public.employees AS e
SET field_access = s.field_access,
    field_active = s.active,
    field_display_name = s.display_name
FROM field_app.staff AS s
WHERE e.cognito_sub = s.subject;

-- Enable field access for every current employee.
UPDATE public.employees SET field_access = true;

ALTER TABLE field_app.assignment
    DROP CONSTRAINT assignment_subject_fkey,
    ADD CONSTRAINT assignment_employee_subject_fkey
        FOREIGN KEY (subject) REFERENCES public.employees (cognito_sub);

ALTER TABLE field_app.record
    DROP CONSTRAINT record_created_by_fkey,
    ADD CONSTRAINT record_employee_subject_fkey
        FOREIGN KEY (created_by) REFERENCES public.employees (cognito_sub);

ALTER TABLE field_app.revision
    DROP CONSTRAINT revision_recorded_by_fkey,
    ADD CONSTRAINT revision_employee_subject_fkey
        FOREIGN KEY (recorded_by) REFERENCES public.employees (cognito_sub);

COMMIT;

-- After the new application is deployed and verified, run separately:
-- DROP TABLE field_app.staff;
