-- Run only after deploying the application version that no longer reads or
-- writes public.field_record.entry_type. The report form now records the
-- configured metrics and optional story directly.

BEGIN;

ALTER TABLE public.field_record
    DROP COLUMN IF EXISTS entry_type;

COMMIT;
