// Validates public submissions and writes their contact, inquiry, pillar, and support links in one transaction.

const inquiryTypes = new Set([
    'donor',
    'funder',
    'university',
    'business',
    'volunteer/mentor',
    'other'
]);

const COUNTRY_OPTIONS = [
    'United States',
    'Solomon Islands',
    'Australia',
    'Canada',
    'New Zealand',
    'United Kingdom'
];

const PILLAR_OPTIONS = {
    education: 'Education',
    basic_needs: 'Basic human needs',
    job_creation: 'Job creation'
};

const SUPPORT_TYPE_OPTIONS = {
    funding: 'Funding',
    student_projects: 'Student projects',
    mentoring: 'Mentoring',
    expertise: 'Expertise',
    in_kind: 'In-kind support'
};

const { enforceWeeklySubmissionLimit } = require('./submission-limits');

const GIVING_RANGE_OPTIONS = [
    'Under $100',
    '$100–$499',
    '$500–$999',
    '$1,000–$4,999',
    '$5,000–$9,999',
    '$10,000 or more',
    'Prefer not to say'
];

class InquiryValidationError extends Error {
    constructor(fields) {
        super('Please review the required inquiry fields.');
        this.name = 'InquiryValidationError';
        this.fields = fields;
    }
}

class InquiryReferenceDataError extends Error {
    constructor(message) {
        super(message);
        this.name = 'InquiryReferenceDataError';
    }
}

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

// Apply type-specific fields and validate the visitor’s choices before opening a transaction.
function validateInquiry(payload = {}) {
    const fields = {};
    const required = (key, label) => {
        const value = text(payload[key]);
        if (!value) fields[key] = `${label} is required.`;
        return value;
    };

    const inquiryType = required('inquiryType', 'Inquiry type');
    if (inquiryType && !inquiryTypes.has(inquiryType)) {
        fields.inquiryType = 'Choose a valid inquiry type.';
    }

    const firstName = required('firstName', 'First name');
    const lastName = required('lastName', 'Last name');
    const email = required('email', 'Email').toLowerCase();
    const phone = required('phone', 'Phone');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fields.email = 'Enter a valid email address.';
    }

    const countryInput = required('country', 'Country');
    let country = countryInput;
    if (countryInput === 'other') {
        country = required('otherCountry', 'Country');
    } else if (countryInput && !COUNTRY_OPTIONS.includes(countryInput)) {
        fields.country = 'Choose a valid country.';
    }

    const pillar = required('pillarOfInterest', 'Pillar of interest');
    if (pillar && !Object.hasOwn(PILLAR_OPTIONS, pillar)) {
        fields.pillarOfInterest = 'Choose a valid pillar.';
    }

    const supportType = required('supportType', 'Type of support');
    if (supportType && !Object.hasOwn(SUPPORT_TYPE_OPTIONS, supportType)) {
        fields.supportType = 'Choose a valid type of support.';
    }

    const message = required('message', 'Message');
    const contactConsent = text(payload.contactConsent) === 'yes';
    if (!contactConsent) fields.contactConsent = 'Permission to contact you is required.';

    const organization = text(payload.organization);
    const organizationRole = text(payload.organizationRole);
    const needsOrganization = ['funder', 'business'].includes(inquiryType);
    const showsOrganization = needsOrganization || inquiryType === 'other';
    if (needsOrganization && !organization) fields.organization = 'Organization is required.';
    if (needsOrganization && !organizationRole) fields.organizationRole = 'Role is required.';

    const university = text(payload.university);
    const program = text(payload.program);
    if (inquiryType === 'university') {
        if (!university) fields.university = 'University is required.';
        if (!program) fields.program = 'Program is required.';
    }

    const givingRange = text(payload.givingRange);
    if (['donor', 'funder'].includes(inquiryType) && !GIVING_RANGE_OPTIONS.includes(givingRange)) {
        fields.givingRange = 'Choose a giving range.';
    }

    if (organization.length > 100) fields.organization = 'Organization must be 100 characters or fewer.';
    if (email.length > 254) fields.email = 'Email must be 254 characters or fewer.';

    if (Object.keys(fields).length) throw new InquiryValidationError(fields);

    return {
        inquiryType,
        firstName,
        lastName,
        email,
        phone,
        organization: showsOrganization ? organization || null : null,
        organizationRole: showsOrganization ? organizationRole || null : null,
        country,
        stateProvince: text(payload.stateProvince) || null,
        pillarCode: pillar,
        pillarName: PILLAR_OPTIONS[pillar],
        supportTypeCode: supportType,
        supportTypeName: SUPPORT_TYPE_OPTIONS[supportType],
        message,
        contactConsent,
        givingRange: ['donor', 'funder'].includes(inquiryType) ? givingRange : null,
        university: inquiryType === 'university' ? university : null,
        program: inquiryType === 'university' ? program : null,
        newsletterOptIn: text(payload.newsletterOptIn) === 'yes',
        sourcePage: '/get_involved'
    };
}

// Resolve the submitted option codes to their database IDs.
async function ensureInquiryReferences(trx, pillarCode, supportTypeCode) {
    if (!Object.hasOwn(PILLAR_OPTIONS, pillarCode) || !Object.hasOwn(SUPPORT_TYPE_OPTIONS, supportTypeCode)) {
        throw new InquiryReferenceDataError('Inquiry reference data has not been configured.');
    }

    const ensureRow = async (table, idColumn, valueColumn, value) => {
        let row = await trx(table).select(idColumn).where({ [valueColumn]: value }).first();
        if (row) return row[idColumn];
        try {
            [row] = await trx(table).insert({ [valueColumn]: value }).returning(idColumn);
            return row[idColumn];
        } catch (error) {
            // A concurrent submission may have inserted the canonical value
            // between the lookup and insert. Re-read it after a unique clash.
            if (error.code !== '23505') throw error;
            row = await trx(table).select(idColumn).where({ [valueColumn]: value }).first();
            if (row) return row[idColumn];
            throw error;
        }
    };

    const pillarId = await ensureRow('pillars', 'pillar_id', 'pillar_name', PILLAR_OPTIONS[pillarCode]);
    const supportTypeId = await ensureRow('support_type', 'support_type_id', 'support_type', SUPPORT_TYPE_OPTIONS[supportTypeCode]);
    return { pillarId, supportTypeId };
}

// Reuse the matching contact and commit the inquiry, its relationships, and its optional receipt job together.
async function createInquiry(db, payload, enqueueConfirmation) {
    const inquiry = validateInquiry(payload);

    return db.transaction(async (trx) => {
        await enforceWeeklySubmissionLimit(trx, inquiry.email, 'inquiry');
        const { pillarId, supportTypeId } = await ensureInquiryReferences(trx, inquiry.pillarCode, inquiry.supportTypeCode);

        const contactValues = {
            contact_first_name: inquiry.firstName,
            contact_last_name: inquiry.lastName,
            contact_phone_number: inquiry.phone
        };
        // Use email to link repeat submissions to the existing contact without overwriting the saved profile.
        let [contact] = await trx('contact')
            .insert({ email: inquiry.email, ...contactValues })
            .onConflict('email')
            .ignore()
            .returning('contact_id');
        if (!contact) {
            contact = await trx('contact')
                .select('contact_id')
                .where({ email: inquiry.email })
                .first();
        }

        const inquiryValues = {
            inquiry_type: inquiry.inquiryType,
            inquiry_message: inquiry.message,
            status: 'New',
            organization: inquiry.organization,
            organization_role: inquiry.organizationRole,
            country: inquiry.country,
            state_province: inquiry.stateProvince,
            giving_range: inquiry.givingRange,
            program: inquiry.program,
            newsletter_opt_in: inquiry.newsletterOptIn,
            source_page: inquiry.sourcePage,
            contact_consent: inquiry.contactConsent,
            university: inquiry.university
        };
        const [createdInquiry] = await trx('inquiries')
            .insert(inquiryValues)
            .returning('inquiry_id');

        // Link the inquiry to its contact, pillar, and support type before the transaction commits.
        await trx('inquiry_contact').insert({
            inquiry_id: createdInquiry.inquiry_id,
            contact_id: contact.contact_id
        });
        await trx('inquiry_pillar').insert({
            inquiry_id: createdInquiry.inquiry_id,
            pillar_id: pillarId
        });
        await trx('inquiry_support').insert({
            inquiry_id: createdInquiry.inquiry_id,
            support_type_id: supportTypeId
        });

        const inquiryId = String(createdInquiry.inquiry_id);
        // Save the receipt job in the same transaction so it only becomes available after the inquiry is saved.
        if (enqueueConfirmation) await enqueueConfirmation(trx, inquiryId, inquiry);
        return { inquiryId };
    });
}

// Keep the CRM constituency tables in sync when staff qualify an inquiry.
// The public form uses `business` for partnership inquiries; accept `partner`
// too so older/imported inquiry records follow the same path.
async function syncQualifiedInquiry(trx, inquiryId) {
    const inquiry = await trx('inquiries as i')
        .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .join('contact as c', 'c.contact_id', 'ic.contact_id')
        .where('i.inquiry_id', inquiryId)
        .select('i.inquiry_type', 'i.status', 'ic.contact_id', 'c.contact_first_name', 'c.contact_last_name', 'i.organization')
        .first();

    if (!inquiry || inquiry.status !== 'Partner/Donor') return;

    if (['donor', 'funder'].includes(inquiry.inquiry_type)) {
        await trx('donors').insert({ contact_id: inquiry.contact_id })
            .onConflict('contact_id').ignore();
        return;
    }

    if (['partner', 'business'].includes(inquiry.inquiry_type)) {
        const contactName = [inquiry.contact_first_name, inquiry.contact_last_name].filter(Boolean).join(' ').trim();
        const partnerName = inquiry.organization || contactName || `Partner contact ${inquiry.contact_id}`;
        await trx('partners').insert({
            contact_id: inquiry.contact_id,
            partner_name: partnerName,
            is_published: false
        }).onConflict('contact_id').merge({ partner_name: partnerName, updated_at: trx.fn.now() });
    }
}

module.exports = {
    createInquiry,
    syncQualifiedInquiry,
    ensureInquiryReferences,
    COUNTRY_OPTIONS,
    PILLAR_OPTIONS,
    SUPPORT_TYPE_OPTIONS,
    GIVING_RANGE_OPTIONS,
    InquiryValidationError,
    InquiryReferenceDataError
};
