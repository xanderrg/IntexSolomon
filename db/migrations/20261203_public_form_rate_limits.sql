-- Keep submission timestamps on the proposal submission records so weekly
-- limits can be calculated per form type and email without storing counters
-- on the shared contact record. Older proposals have unknown timestamps and
-- remain NULL; new submissions receive the default timestamp.

BEGIN;

ALTER TABLE public.inquiries
    ADD COLUMN IF NOT EXISTS created_at timestamptz;

ALTER TABLE public.inquiries
    ALTER COLUMN created_at SET DEFAULT now();

ALTER TABLE public.university_project_proposal
    ADD COLUMN IF NOT EXISTS created_at timestamptz;

ALTER TABLE public.university_project_proposal
    ALTER COLUMN created_at SET DEFAULT now();

CREATE INDEX IF NOT EXISTS university_project_proposal_created_at_idx
    ON public.university_project_proposal (created_at);

CREATE INDEX IF NOT EXISTS inquiries_created_at_idx
    ON public.inquiries (created_at);

COMMIT;
