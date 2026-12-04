-- Employee invitations: add a contact email, keep employee IDs generated,
-- and retain legacy account approval columns without requiring the old workflow.
BEGIN;

-- Adjust the existing public.employees schema for this migration.
ALTER TABLE public.employees
    ADD COLUMN IF NOT EXISTS emp_email text;

ALTER TABLE public.employees
    ALTER COLUMN account_status SET DEFAULT 'approved',
    ALTER COLUMN employee_id SET DEFAULT nextval('public.employees_employee_id_seq'::regclass);

SELECT setval(
    'public.employees_employee_id_seq'::regclass,
    COALESCE((SELECT MAX(employee_id) FROM public.employees), 1),
    EXISTS (SELECT 1 FROM public.employees)
);

-- Add the employees_username_unique_idx index for the columns and conditions below.
CREATE UNIQUE INDEX IF NOT EXISTS employees_username_unique_idx
    ON public.employees (lower(emp_username))
    WHERE emp_username IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS employees_email_unique_idx
    ON public.employees (lower(emp_email))
    WHERE emp_email IS NOT NULL AND btrim(emp_email) <> '';

ALTER TABLE public.employee_access_audit
    DROP CONSTRAINT IF EXISTS employee_access_audit_event_type_check;
ALTER TABLE public.employee_access_audit
    ADD CONSTRAINT employee_access_audit_event_type_check
    CHECK (event_type IN ('account_approved', 'role_changed', 'employee_created'));

COMMIT;
