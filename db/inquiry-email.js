// Enqueues transactional receipts with inquiries and uses an SES worker to process and retry saved receipt jobs.

const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');

const outbox = 'inquiry_email_outbox';
const maxAttempts = 5;

// Snapshot the email text from the validated submission inside the inquiry transaction.
async function enqueueInquiryEmail(trx, inquiryId, inquiry) {
    const details = [
        ['Inquiry type', inquiry.inquiryType],
        ['Name', [inquiry.firstName, inquiry.lastName].filter(Boolean).join(' ')],
        ['Organization', inquiry.organization],
        ['Role', inquiry.organizationRole],
        ['Location', [inquiry.stateProvince, inquiry.country].filter(Boolean).join(', ')],
        ['Pillar of interest', inquiry.pillarName],
        ['Type of support', inquiry.supportTypeName],
        ['University', inquiry.university],
        ['Program', inquiry.program]
    ].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);

    const body = [
        `Hi ${inquiry.firstName},`,
        'Thank you for reaching out to Solomon Rise & Care. We received your inquiry, and someone from our team will be in touch soon.',
        [`Your inquiry #${inquiryId}`, ...details].join('\n'),
        `Your message\n${inquiry.message}`,
        'If you’d like to add anything, reply to this email.',
        'Solomon Rise & Care'
    ].join('\n\n');

    await trx(outbox).insert({
        inquiry_id: inquiryId, recipient: inquiry.email, message_body: body
    }).onConflict('inquiry_id').ignore();
}

// Use the instance role to send through SES. Each poll claims a bounded number of database jobs.
function startInquiryEmailWorker(db, config) {
    const client = new SESv2Client({ region: config.region, maxAttempts: 1 });
    let running = false;

    const processQueue = async () => {
        if (running) return;
        running = true;
        try {
            for (let index = 0; index < 10; index++) {
                // An atomic claim keeps two Beanstalk instances from sending the same job simultaneously.
                const { rows: [job] } = await db.raw(`
                    UPDATE inquiry_email_outbox SET attempts = attempts + 1,
                        next_attempt_at = now() + interval '2 minutes'
                    WHERE inquiry_id = (
                        SELECT inquiry_id FROM inquiry_email_outbox
                        WHERE sent_at IS NULL AND attempts < ? AND next_attempt_at <= now()
                        ORDER BY next_attempt_at, inquiry_id LIMIT 1 FOR UPDATE SKIP LOCKED
                    )
                    RETURNING inquiry_id, recipient, message_body, attempts
                `, [maxAttempts]);
                if (!job) break;

                // Match the attempt number so an expired worker cannot overwrite a newer claim.
                const claimed = () => db(outbox).where({ inquiry_id: job.inquiry_id, attempts: job.attempts });
                let receipt;
                try {
                    receipt = await client.send(new SendEmailCommand({
                        FromEmailAddress: config.from,
                        ReplyToAddresses: [config.replyTo || config.from],
                        Destination: { ToAddresses: [job.recipient] },
                        Content: { Simple: {
                            Subject: { Data: 'We received your inquiry | Solomon Rise & Care', Charset: 'UTF-8' },
                            Body: { Text: { Data: job.message_body, Charset: 'UTF-8' } }
                        } }
                    }), { abortSignal: AbortSignal.timeout(15000) });
                } catch (error) {
                    await claimed().update({
                        // Double the retry delay with each failed attempt, up to the configured attempt limit.
                        next_attempt_at: db.raw("now() + (? * interval '1 minute')", [2 ** job.attempts]),
                        last_error: String(error.name || 'SendFailed').slice(0, 80)
                    });
                    console.error('Inquiry receipt send failed:', { inquiryId: job.inquiry_id, code: error.name });
                    continue;
                }

                // SES accepted the email. Keep the receipt ID and remove the duplicate personal data.
                await claimed().update({
                    sent_at: db.fn.now(), ses_message_id: receipt.MessageId, last_error: null,
                    recipient: null, message_body: null
                });
            }
        } catch (error) {
            console.error('Inquiry receipt queue unavailable:', error.code || error.name);
        } finally {
            running = false;
        }
    };

    // Poll for new and due jobs while letting Node exit when the timer is the only work left.
    setInterval(processQueue, 15000).unref();
    void processQueue();
}

module.exports = { enqueueInquiryEmail, startInquiryEmailWorker };
