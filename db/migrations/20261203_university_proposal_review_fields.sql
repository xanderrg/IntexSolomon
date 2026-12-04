-- Store the student's submitted project details and consent separately from
-- the published opportunity they selected. Proposal status is staff-managed.

-- Apply the submission metadata fields together so staff can review a consistent proposal record.
BEGIN;

-- Adjust the existing public.university_project_proposal schema for this migration.
ALTER TABLE public.university_project_proposal
    ADD COLUMN IF NOT EXISTS proposal_title text,
    ADD COLUMN IF NOT EXISTS proposal_pillar text,
    ADD COLUMN IF NOT EXISTS proposal_description text,
    ADD COLUMN IF NOT EXISTS proposal_status text NOT NULL DEFAULT 'open',
    ADD COLUMN IF NOT EXISTS contact_consent boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.university_project_proposal'::regclass
          AND conname = 'university_project_proposal_status_check'
    ) THEN
        ALTER TABLE public.university_project_proposal
            ADD CONSTRAINT university_project_proposal_status_check
            CHECK (proposal_status IN ('open', 'in_review', 'accepted', 'rejected'));
    END IF;
END $$;

COMMIT;
