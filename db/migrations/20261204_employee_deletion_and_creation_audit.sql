-- Preserve employee records and record who created each project/business.
-- Deleted employee usernames and emails can be reused after Cognito deletion.
BEGIN;

-- Adjust the existing public.employees schema for this migration.
ALTER TABLE public.employees
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS deleted_by bigint REFERENCES public.employees(employee_id) ON DELETE RESTRICT;

ALTER TABLE public.employees
    DROP CONSTRAINT IF EXISTS employees_account_status_check;
ALTER TABLE public.employees
    ADD CONSTRAINT employees_account_status_check
    CHECK (account_status IN ('pending', 'approved', 'blocked', 'deleted'));

DROP INDEX IF EXISTS public.employees_username_unique_idx;
DROP INDEX IF EXISTS public.employees_email_unique_idx;
-- Add the employees_username_unique_idx index for the columns and conditions below.
CREATE UNIQUE INDEX employees_username_unique_idx
    ON public.employees (lower(emp_username))
    WHERE emp_username IS NOT NULL AND account_status <> 'deleted';
CREATE UNIQUE INDEX employees_email_unique_idx
    ON public.employees (lower(emp_email))
    WHERE emp_email IS NOT NULL AND btrim(emp_email) <> '' AND account_status <> 'deleted';

ALTER TABLE public.employee_access_audit
    ADD COLUMN IF NOT EXISTS old_field_access boolean,
    ADD COLUMN IF NOT EXISTS new_field_access boolean;
ALTER TABLE public.employee_access_audit
    DROP CONSTRAINT IF EXISTS employee_access_audit_event_type_check;
ALTER TABLE public.employee_access_audit
    ADD CONSTRAINT employee_access_audit_event_type_check
    CHECK (event_type IN ('account_approved', 'role_changed', 'employee_created',
        'field_access_granted', 'field_access_removed', 'employee_deleted'));

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS created_by bigint REFERENCES public.employees(employee_id) ON DELETE RESTRICT;
ALTER TABLE public.businesses
    ADD COLUMN IF NOT EXISTS created_by bigint REFERENCES public.employees(employee_id) ON DELETE RESTRICT;

COMMIT;
