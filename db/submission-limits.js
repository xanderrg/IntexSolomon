// Applies a weekly submission limit using normalized email and form type so repeat requests cannot bypass the limit by racing.

const WEEKLY_SUBMISSION_LIMIT = 3;

class SubmissionRateLimitError extends Error {
    constructor(formLabel) {
        super(`This email has reached the limit of ${WEEKLY_SUBMISSION_LIMIT} ${formLabel} in the last 7 days. Please try again after one of those submissions is more than 7 days old.`);
        this.name = 'SubmissionRateLimitError';
        this.limit = WEEKLY_SUBMISSION_LIMIT;
        this.formLabel = formLabel;
    }
}

async function enforceWeeklySubmissionLimit(trx, email, submissionType) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const submissionTypes = {
        inquiry: {
            label: 'inquiries',
            count: () => trx('inquiries as i')
                .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
                .join('contact as c', 'c.contact_id', 'ic.contact_id')
                .whereRaw('LOWER(c.email) = ?', [normalizedEmail])
                .where('i.created_at', '>=', trx.raw("now() - interval '7 days'"))
                .countDistinct({ submission_count: 'i.inquiry_id' })
                .first()
        },
        university_proposal: {
            label: 'university project proposals',
            count: () => trx('university_project_proposal as upp')
                .join('university_contact as uc', 'uc.univ_proposal_id', 'upp.univ_proposal_id')
                .join('contact as c', 'c.contact_id', 'uc.contact_id')
                .whereRaw('LOWER(c.email) = ?', [normalizedEmail])
                .where('upp.created_at', '>=', trx.raw("now() - interval '7 days'"))
                .countDistinct({ submission_count: 'upp.univ_proposal_id' })
                .first()
        }
    };

    const config = submissionTypes[submissionType];
    if (!config) throw new Error(`Unknown public form submission type: ${submissionType}`);

    // Keep simultaneous requests for the same email and form type from passing
    // the limit check together. The lock is released with the transaction.
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [
        `public-form-rate-limit:${submissionType}:${normalizedEmail}`
    ]);

    const result = await config.count();
    if (Number(result?.submission_count || 0) >= WEEKLY_SUBMISSION_LIMIT) {
        throw new SubmissionRateLimitError(config.label);
    }
}

module.exports = {
    WEEKLY_SUBMISSION_LIMIT,
    SubmissionRateLimitError,
    enforceWeeklySubmissionLimit
};
