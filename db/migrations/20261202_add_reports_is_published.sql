-- Add the visibility flag expected by the public reports pages and admin form.
-- Existing rows stay hidden until an admin/editor deliberately publishes them.

BEGIN;

-- Adjust the existing public.reports schema for this migration.
ALTER TABLE public.reports
    ADD COLUMN IF NOT EXISTS is_published boolean NOT NULL DEFAULT false;

-- Add the reports_public_listing_idx index for the columns and conditions below.
CREATE INDEX IF NOT EXISTS reports_public_listing_idx
    ON public.reports (category, is_published, report_year DESC, report_title);

COMMIT;
