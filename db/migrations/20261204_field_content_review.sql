-- Review state for story/photo submissions before the field report is published.
-- Keeps individual content approval independent from field report approval.
BEGIN;

CREATE TABLE IF NOT EXISTS public.field_content_review (
    content_id uuid PRIMARY KEY,
    approval_status text NOT NULL DEFAULT 'pending'
        CHECK (approval_status IN ('pending', 'approved', 'rejected')),
    reviewed_by bigint REFERENCES public.employees(employee_id) ON DELETE RESTRICT,
    reviewed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL))
);

CREATE INDEX IF NOT EXISTS field_content_review_status_idx
    ON public.field_content_review(approval_status, created_at DESC);

COMMIT;
