-- One receipt job belongs to one inquiry. Removing the inquiry also removes its receipt job.
CREATE TABLE IF NOT EXISTS public.inquiry_email_outbox (
    inquiry_id bigint PRIMARY KEY REFERENCES public.inquiries(inquiry_id) ON DELETE CASCADE,
    recipient text,
    message_body text,
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    ses_message_id text,
    last_error text
);

-- Index only pending jobs with attempts left, which are the rows the worker polls.
CREATE INDEX IF NOT EXISTS inquiry_email_outbox_ready_idx
    ON public.inquiry_email_outbox (next_attempt_at)
    WHERE sent_at IS NULL AND attempts < 5;
