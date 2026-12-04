-- Add CRM ownership and activity tracking as one schema change.
BEGIN;
-- Adjust the existing public.inquiries schema for this migration.
ALTER TABLE public.inquiries ADD COLUMN IF NOT EXISTS assigned_employee bigint;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='inquiries_assigned_employee_fkey' AND conrelid='public.inquiries'::regclass) THEN
    ALTER TABLE public.inquiries ADD CONSTRAINT inquiries_assigned_employee_fkey
      FOREIGN KEY (assigned_employee) REFERENCES public.employees(employee_id) ON DELETE SET NULL;
  END IF;
END $$;
-- Add the inquiries_assigned_employee_idx index for the columns and conditions below.
CREATE INDEX IF NOT EXISTS inquiries_assigned_employee_idx ON public.inquiries (assigned_employee);

CREATE SEQUENCE IF NOT EXISTS public.inquiry_activity_type_activity_type_id_seq;
ALTER SEQUENCE public.inquiry_activity_type_activity_type_id_seq OWNED BY public.inquiry_activity_type.activity_type_id;
SELECT setval('public.inquiry_activity_type_activity_type_id_seq'::regclass, COALESCE((SELECT MAX(activity_type_id) FROM public.inquiry_activity_type), 0) + 1, false);
ALTER TABLE public.inquiry_activity_type ALTER COLUMN activity_type_id SET DEFAULT nextval('public.inquiry_activity_type_activity_type_id_seq'::regclass);

CREATE SEQUENCE IF NOT EXISTS public.inquiry_activity_activity_id_seq;
ALTER SEQUENCE public.inquiry_activity_activity_id_seq OWNED BY public.inquiry_activity.activity_id;
SELECT setval('public.inquiry_activity_activity_id_seq'::regclass, COALESCE((SELECT MAX(activity_id) FROM public.inquiry_activity), 0) + 1, false);
ALTER TABLE public.inquiry_activity ALTER COLUMN activity_id SET DEFAULT nextval('public.inquiry_activity_activity_id_seq'::regclass);

-- Communication methods plus system events used in the history panel.
WITH choices(ord, activity_name) AS (
  VALUES (1,'Call'),(2,'Email'),(3,'In person'),(4,'Zoom'),(5,'Other'),
         (6,'Status changed'),(7,'Assigned employee'),(8,'Accepted as donor'),(9,'Accepted as partner')
), missing AS (
  SELECT c.ord, c.activity_name FROM choices c
  WHERE NOT EXISTS (SELECT 1 FROM public.inquiry_activity_type t WHERE lower(t.activity_name)=lower(c.activity_name))
), base AS (
  SELECT COALESCE(MAX(activity_type_id),0) AS id FROM public.inquiry_activity_type
)
-- Populate public.inquiry_activity_type using the rows or query defined below.
INSERT INTO public.inquiry_activity_type (activity_type_id, activity_name)
SELECT base.id + ROW_NUMBER() OVER (ORDER BY missing.ord), missing.activity_name FROM missing CROSS JOIN base;

CREATE INDEX IF NOT EXISTS inquiry_activity_inquiry_time_idx
  ON public.inquiry_activity (inquiry_id, occurred_at DESC, activity_id DESC);
COMMIT;