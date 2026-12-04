// Application entry point. Configures Express, mounts authenticated staff routes, and renders public pages from PostgreSQL and S3.

require('dotenv').config({ quiet: true });

const express = require('express');
const app = express();
const path = require("path");
const bodyParser = require("body-parser");
const session = require("express-session");
const multer = require("multer");
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { logDatabaseError } =
    require("./db/databaseLogger");
const { fieldRequest } = require('./db/databaseLogger');
const { getPhotoGallery, getPhotoUrl, getPhotoJpeg, isSelectablePhotoKey, photoFileType } = require('./db/photo-gallery');
const { addImpactPageDefaults } = require('./db/impact-page-fields');
const { addGetInvolvedTextDefaults } = require('./db/get-involved-page-fields');
const { SubmissionRateLimitError, enforceWeeklySubmissionLimit } = require('./db/submission-limits');
const { createSiteVisitorAnalytics } = require('./analytics/site-visitors');

const REPORT_TYPES = {
    annual: { title: 'Annual reports', intro: 'Year-by-year updates on SR&C programs, progress, and priorities.', pageName: 'reports/annual' },
    financial: { title: 'Financial reports', intro: 'Financial statements and summaries shared for transparency.', pageName: 'reports/financial' },
    governance: { title: 'Governance reports', intro: 'Governance policies and organizational documents available to the public.', pageName: 'reports/governance' }
};

const GET_INVOLVED_HERO_FIELD_KEY = 'get_involved.hero_image';
const GET_INVOLVED_HERO_S3_KEY = 'IMG_8956.HEIC';
const GET_INVOLVED_HERO_S3_BUCKET = 'solomon-website-photos-842422316576-ap-southeast-2-an';
const GET_INVOLVED_SKILLS_S3_KEY = 'Small business classes.JPG';
const GET_INVOLVED_GIVING_S3_KEY = 'Home Construction.JPG';
const GET_INVOLVED_PARTNERSHIP_S3_KEY = 'IMG_3438.JPG';
const GET_INVOLVED_UNIVERSITY_S3_KEY = 'Education - 2.JPG';
const GET_INVOLVED_CARD_IMAGE_FIELDS = [
    {
        content_id: 'get-involved-giving-image',
        field_key: 'get_involved.options.giving.image',
        label: 'Giving and support card image',
        s3_key: GET_INVOLVED_GIVING_S3_KEY
    },
    {
        content_id: 'get-involved-partnership-image',
        field_key: 'get_involved.options.partnership.image',
        label: 'Partnership card image',
        s3_key: GET_INVOLVED_PARTNERSHIP_S3_KEY
    },
    {
        content_id: 'get-involved-skills-image',
        field_key: 'get_involved.options.expertise.image',
        label: 'Share your skills card image',
        s3_key: GET_INVOLVED_SKILLS_S3_KEY
    },
    {
        content_id: 'get-involved-university-image',
        field_key: 'get_involved.options.university.image',
        label: 'University projects card image',
        s3_key: GET_INVOLVED_UNIVERSITY_S3_KEY
    }
];
const HOME_LOGO_FIELD_KEY = 'site.logo_image';
const HOME_LOGO_S3_KEY = 'solomon-logo-images/logo-png/7.png';
const HOME_LOGO_S3_BUCKET = 'solomon-website-photos-842422316576-ap-southeast-2-an';
const HEADER_LOGO_FALLBACK_PHOTO_ID = '1e83bd75-0f37-486e-9ad4-b9142f247dec';

async function findPhotoIdForS3Key(database, s3Key) {
    const exactMatch = await database('photo_library')
        .where({ s3_file_key: s3Key })
        .first('photo_id');
    if (exactMatch) return exactMatch.photo_id;

    const pathMatch = await database('photo_library')
        .where('s3_file_key', 'like', `%/${s3Key}`)
        .first('photo_id');
    return pathMatch?.photo_id || null;
}

function s3FolderPath(s3Key) {
    if (typeof s3Key !== 'string') return '';
    const separator = s3Key.lastIndexOf('/');
    return separator >= 0 ? s3Key.slice(0, separator) : '';
}

async function getPublishedPageImageUrl(database, { pageName, fieldKey, fallbackS3Key, bucket }) {
    const publishedField = await database('pages as p')
        .join('page_revision as pr', 'p.published_revision_id', 'pr.revision_id')
        .join('page_content as pc', 'pr.revision_id', 'pc.revision_id')
        .leftJoin('photo_library as photo', 'photo.photo_id', 'pc.photo_id')
        .where('p.page_name', pageName)
        .where('pr.status', 'published')
        .where('pc.field_key', fieldKey)
        .first('pc.photo_id', 'pc.content_value', 'photo.alt_text');

    if (publishedField?.photo_id) {
        return {
            url: await getPhotoUrl(database, publishedField.photo_id, { bucket }),
            altText: publishedField.alt_text || ''
        };
    }
    if (publishedField?.content_value) return { url: publishedField.content_value, altText: '' };

    const fallbackPhotoId = await findPhotoIdForS3Key(database, fallbackS3Key);
    if (!fallbackPhotoId) return null;
    const [url, photo] = await Promise.all([
        getPhotoUrl(database, fallbackPhotoId, { bucket }),
        database('photo_library').where({ photo_id: fallbackPhotoId }).first('alt_text')
    ]);
    return { url, altText: photo?.alt_text || '' };
}

async function getGetInvolvedRenderData(database, revisionId = null) {
    const content = await getGetInvolvedPageContent(database, {
        revisionId,
        photoBucket: GET_INVOLVED_HERO_S3_BUCKET
    }).catch(error => {
        console.error('Unable to load Get Involved CMS content:', error.message);
        return {};
    });

    const imageFields = [
        { fieldKey: GET_INVOLVED_HERO_FIELD_KEY, fallbackS3Key: GET_INVOLVED_HERO_S3_KEY },
        ...GET_INVOLVED_CARD_IMAGE_FIELDS.map(field => ({
            fieldKey: field.field_key,
            fallbackS3Key: field.s3_key
        }))
    ];
    await Promise.all(imageFields.map(async ({ fieldKey, fallbackS3Key }) => {
        if (content[fieldKey]) return;
        try {
            const image = await getPublishedPageImageUrl(database, {
                pageName: 'get_involved',
                fieldKey,
                fallbackS3Key,
                bucket: GET_INVOLVED_HERO_S3_BUCKET
            });
            content[fieldKey] = image?.url || '';
            content[`${fieldKey}__alt_text`] = image?.altText || '';
        } catch (error) {
            console.error(`Unable to load Get Involved image ${fieldKey}:`, error.message);
            content[fieldKey] = '';
        }
    }));

    let universityProjects = [];
    try {
        universityProjects = await database('university_projects')
            .where({ univ_is_published: true })
            .select('univ_project_id', 'univ_project_title', 'univ_project_pillar', 'univ_project_desc')
            .orderBy('univ_project_id', 'desc');
    } catch (error) {
        console.error('Unable to load university project opportunities:', error.code || error.name);
    }

    return {
        content,
        universityProjects,
        universityProjectPillars: Object.values(PILLAR_OPTIONS),
        heroPhotoUrl: content[GET_INVOLVED_HERO_FIELD_KEY],
        givingPhotoUrl: content[GET_INVOLVED_CARD_IMAGE_FIELDS[0].field_key],
        partnershipPhotoUrl: content[GET_INVOLVED_CARD_IMAGE_FIELDS[1].field_key],
        skillsPhotoUrl: content[GET_INVOLVED_CARD_IMAGE_FIELDS[2].field_key],
        universityPhotoUrl: content[GET_INVOLVED_CARD_IMAGE_FIELDS[3].field_key]
    };
}

let reportsS3Client;
function getReportsS3Client() {
    if (!process.env.REPORTS_S3_BUCKET) throw new Error('REPORTS_S3_BUCKET is not configured');
    if (!reportsS3Client) {
        const { S3Client } = require('@aws-sdk/client-s3');
        reportsS3Client = new S3Client({ region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION });
    }
    return reportsS3Client;
}

let universityProposalsS3Client;
function getUniversityProposalsS3Client() {
    if (!universityProposalsS3Client) {
        const { S3Client } = require('@aws-sdk/client-s3');
        universityProposalsS3Client = new S3Client({
            region: process.env.UNIVERSITY_PROPOSALS_S3_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2'
        });
    }
    return universityProposalsS3Client;
}

const universityProposalUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 12 }
});

function parseUniversityProposalUpload(req, res, next) {
    universityProposalUpload.single('proposal_document')(req, res, (error) => {
        if (!error) return next();
        if (error instanceof multer.MulterError) {
            const tooLarge = error.code === 'LIMIT_FILE_SIZE';
            return res.status(tooLarge ? 413 : 400).json({
                error: tooLarge ? 'The proposal file must be 10 MB or smaller.' : 'Choose one proposal file and try again.'
            });
        }
        return next(error);
    });
}

const {
    createInquiry,
    ensureInquiryReferences,
    syncQualifiedInquiry,
    COUNTRY_OPTIONS,
    PILLAR_OPTIONS,
    SUPPORT_TYPE_OPTIONS,
    GIVING_RANGE_OPTIONS,
    InquiryValidationError,
    InquiryReferenceDataError
} = require('./db/inquiries');
const {
    getHomeContent,
    getImpactContent,
    getSolomonCalendarYear,
    getImpactPageContent,
    getGetInvolvedPageContent
} = require('./db/public-content');
const port = Number(process.env.PORT || 3000);
app.set('views', path.join(__dirname, 'views'));

// Preview the field app on its own loopback port so its offline cache and
// sample records stay separate from the main site.
const fieldPreview = process.argv.includes('--field-preview');
if (fieldPreview && process.env.NODE_ENV === 'production') {
    throw new Error('Field preview is for local use only.');
}

if (fieldPreview) {
    const preview = express();
    const previewPort = Number(process.env.PORT || 3001);
    preview.set('views', path.join(__dirname, 'views'));
    preview.use('/fieldapp', express.static(path.join(__dirname, 'public/fieldapp'), { index: false }));
    preview.get('/fieldapp/', (req, res) => {
        if (!req.path.endsWith('/')) return res.redirect('/fieldapp/');
        res.render('fieldapp/fieldform.ejs');
    });
    preview.get('/fieldapp/api/setup', (req, res) => res.set('Cache-Control', 'no-store').json({
        owner: 'local-preview',
        name: 'Sample field worker',
        preview: true,
        readyUntil: Date.now() + 45 * 86400000,
        types: [
            { id: '1', name: 'WASH Station', metrics: [{ id: '1', name: 'People Served', type: 'integer', description: 'People served through this basic human needs project.' }, { id: '5', name: 'Hours Contributed', type: 'numeric', description: 'Hours contributed to this basic human needs project.' }] },
            { id: '2', name: 'School Fee Support', metrics: [{ id: '1', name: 'People Served', type: 'integer', description: 'Students registered through this project.' }, { id: '5', name: 'Hours Contributed', type: 'numeric', description: 'Hours contributed to education through this project.' }] },
            { id: '3', name: 'Business', metrics: [{ id: '3', name: 'Employee Count', type: 'integer', description: 'Current number of employees at this business.' }, { id: '4', name: 'Monthly Revenue', type: 'numeric', description: 'Revenue for the latest full month (SBD).' }] },
        ],
        works: [
            { id: '1', kind: 'project', name: 'Water and sanitation', project_type_id: '1', lat: -9.43, lon: 159.95 },
            { id: '2', kind: 'project', name: 'School fee support', project_type_id: '2', lat: -8.11, lon: 156.84 },
            { id: '3', kind: 'business', name: 'Café pilot', project_type_id: '3', lat: -8.10, lon: 156.86 },
        ],
    }));
    preview.listen(previewPort, '127.0.0.1', error => {
        if (error) throw error;
        console.log(`Field preview: http://localhost:${previewPort}/fieldapp/`);
    });
    return;
}



const createAdminWorkspace = require('./admin-workspace-routes');
const db = require('./db/connection');

// HEIC and HEIF assets stay in S3 in their original format. Convert them only
// when a browser asks for the JPEG representation used by the CMS and website.
// Serve a JPEG representation for library images that need conversion before browsers can display them.
app.get('/media/photos/:photoId.jpg', async (req, res) => {
    const allowedBuckets = new Set([
        process.env.PHOTOS_S3_BUCKET,
        GET_INVOLVED_HERO_S3_BUCKET,
        HOME_LOGO_S3_BUCKET
    ].filter(Boolean));
    const bucket = req.query.bucket;
    if (!db || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.photoId) ||
        typeof bucket !== 'string' || !allowedBuckets.has(bucket)) {
        return res.sendStatus(404);
    }

    try {
        const jpeg = await getPhotoJpeg(db, req.params.photoId, bucket);
        if (!jpeg) return res.sendStatus(404);
        res.set('Cache-Control', 'public, max-age=3600');
        return res.type('image/jpeg').send(jpeg);
    } catch (error) {
        console.error('Unable to convert HEIC photo for browser display:', error.message);
        if (error.statusCode === 413 || error.statusCode === 422) {
            return res.sendStatus(error.statusCode);
        }
        if (error.name === 'NoSuchKey' || error.Code === 'NoSuchKey') {
            return res.sendStatus(404);
        }
        return res.sendStatus(503);
    }
});

class KnexAdminSessionStore extends session.Store {
    constructor(knex) {
        super();
        this.knex = knex;
    }
    get(sid, callback) {
        this.knex('admin_session').select('data').where({ sid }).where('expires_at', '>', new Date()).first()
            .then((row) => callback(null, row?.data || null), callback);
    }
    set(sid, data, callback) {
        const expiresAt = data.cookie?.expires ? new Date(data.cookie.expires) : new Date(Date.now() + 8 * 60 * 60 * 1000);
        this.knex('admin_session').insert({ sid, data, expires_at: expiresAt })
            .onConflict('sid').merge({ data, expires_at: expiresAt })
            .then(() => callback?.(null), callback);
    }
    touch(sid, data, callback) {
        const expiresAt = data.cookie?.expires ? new Date(data.cookie.expires) : new Date(Date.now() + 8 * 60 * 60 * 1000);
        this.knex('admin_session').where({ sid }).update({ expires_at: expiresAt })
            .then(() => callback?.(null), callback);
    }
    destroy(sid, callback) {
        this.knex('admin_session').where({ sid }).delete().then(() => callback?.(null), callback);
    }
}

// Serve the shared logo from the published Home & About page revision.
app.get('/solomon-rise-and-care-logo.png', async (req, res, next) => {
    if (db && req.query.fallback !== '1') {
        try {
            const logoField = await db('pages as p')
                .join('page_revision as pr', 'p.published_revision_id', 'pr.revision_id')
                .join('page_content as pc', 'pr.revision_id', 'pc.revision_id')
                .where('p.page_name', 'home')
                .where('pr.status', 'published')
                .where('pc.field_key', HOME_LOGO_FIELD_KEY)
                .first('pc.photo_id');
            const photoId = logoField?.photo_id ||
                await findPhotoIdForS3Key(db, HOME_LOGO_S3_KEY) ||
                HEADER_LOGO_FALLBACK_PHOTO_ID;
            const url = await getPhotoUrl(db, photoId, {
                allowSvg: true,
                bucket: HOME_LOGO_S3_BUCKET
            });
            if (url) {
                res.set('Cache-Control', 'private, max-age=60');
                return res.redirect(url);
            }
        } catch (error) {
            console.error('Unable to load header logo:', error.message);
        }
    }
    // Serve the bundled PNG for fallback requests and unavailable S3 URLs.
    next();
});

app.use(express.static(path.join(__dirname, 'public')));

// Restrict post-Cognito redirects to pages inside the admin site.
// Validate the post-login destination before using it in a redirect.
function safeAdminReturnTo(value) {
    if (typeof value !== 'string' || value.startsWith('//')) return '/admin';
    try {
        const target = new URL(value, 'http://localhost');
        if (target.origin !== 'http://localhost' ||
            (target.pathname !== '/admin' && !target.pathname.startsWith('/admin/'))) return '/admin';
        return target.pathname + target.search + target.hash;
    } catch {
        return '/admin';
    }
}

// REQUIRE LOGIN FUNCTION

// Check the signed-in employee before granting access to admin pages.
async function requireLogin(req, res, next){
    if (!req.session?.loggedIn) {
        const returnTo = safeAdminReturnTo(req.originalUrl);
        return res.redirect('/admin/login?returnTo=' + encodeURIComponent(returnTo));
    }
    const employeeId = req.session.employeeId || req.session.employee_id;
    if (!db || !validRecordId(String(employeeId || ''))) {
        return res.status(403).render('admin/forbidden.ejs');
    }
    try {
        const employee = await db('employees')
            .select('employee_id', 'emp_username', 'emp_first_name', 'emp_last_name', 'admin_role', 'account_status')
            .where({ employee_id: employeeId })
            .first();
        const role = String(employee?.admin_role || '').trim().toLowerCase();
        if (!employee || employee.account_status !== 'approved' || !['admin', 'editor', 'viewer'].includes(role)) {
            return res.status(403).render('admin/forbidden.ejs');
        }
        req.employee = employee;
        req.session.adminRole = role;
        next();
    } catch (error) {
    logDatabaseError(error, {
        route: req.path,
        errorType: "admin_auth_query_failure"
    });

    return res.status(503).send(
        'Unable to verify staff access right now.'
    );
}
};

function requirePageEditor(req, res, next) {
    const role = getSessionRole(req);

    if (!['admin', 'editor'].includes(role)) {
        return res.status(403).send(
            'Access denied. Only administrators and editors can modify website pages.'
        );
    }

    next();
};

function getSessionRole(req) {
    return String(req.session?.adminRole || req.session?.admin_role || req.session?.role || '').trim().toLowerCase();
}

// Enforce allowed roles in route middleware so direct HTTP requests follow the same rules as the UI.
function requireAdminRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.session?.loggedIn) return res.redirect('/');
        if (!allowedRoles.includes(getSessionRole(req))) {
            if (req.method === 'GET' || req.method === 'HEAD') {
                return res.redirect(303, '/admin/dashboard');
            }
            return res.status(403).render('admin/forbidden.ejs');
        }
        next();
    };
}

// Bind form submissions to the admin session using a per-session CSRF token.
function ensureAdminCsrfToken(req) {
    if (!req.session.adminCsrfToken) {
        req.session.adminCsrfToken = crypto.randomBytes(24).toString('hex');
    }
    return req.session.adminCsrfToken;
}

function requireAdminCsrf(req, res, next) {
    const expected = Buffer.from(String(req.session?.adminCsrfToken || ''));
    const supplied = Buffer.from(String(req.body?._csrf || ''));
    if (!expected.length || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
        if (req.method === 'POST' && req.path === '/admin/logout') {
            return req.session.destroy((error) => {
                if (error) console.error('Unable to end stale admin session:', error.message)
                res.clearCookie('srca.admin', {
                    httpOnly: true,
                    secure: process.env.NODE_ENV === 'production',
                    sameSite: 'lax',
                    path: '/'
                })
                return res.redirect(303, '/admin/login')
            })
        }
        return res.status(403).send('Your form session expired. Return to the admin page and try again.');
    }
    next();
}

const employeeRoles = ['Admin', 'Editor', 'Viewer', 'Field Worker'];

function normalizeEmployeeRole(value) {
    const role = employeeRoles.find((item) => item.toLowerCase() === String(value || '').trim().toLowerCase());
    return role || '';
}

function validRecordId(value) {
    return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

function validAdminDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function projectTypeFormValues(body = {}) {
    return {
        project_type_name: typeof body.project_type_name === 'string' ? body.project_type_name.trim() : '',
        project_type_description: typeof body.project_type_description === 'string' ? body.project_type_description.trim() : ''
    };
}

function validateProjectType(values) {
    const errors = {};
    if (!values.project_type_name) errors.project_type_name = 'Enter a project type name.';
    else if (values.project_type_name.length > 100) errors.project_type_name = 'Use 100 characters or fewer.';
    if (!values.project_type_description) errors.project_type_description = 'Enter a description.';
    else if (values.project_type_description.length > 2000) errors.project_type_description = 'Use 2,000 characters or fewer.';
    return errors;
}

function employeeFormValues(body = {}) {
    return {
        emp_username: typeof body.emp_username === 'string' ? body.emp_username.trim() : '',
        emp_first_name: typeof body.emp_first_name === 'string' ? body.emp_first_name.trim() : '',
        emp_last_name: typeof body.emp_last_name === 'string' ? body.emp_last_name.trim() : '',
        admin_role: normalizeEmployeeRole(body.admin_role),
        emp_note: typeof body.emp_note === 'string' ? body.emp_note.trim() : ''
    };
}

function validateEmployee(values) {
    const errors = {};
    if (!values.emp_username) errors.emp_username = 'Enter the employee’s AWS username or email.';
    else if (values.emp_username.length > 254) errors.emp_username = 'Use 254 characters or fewer.';
    if (!values.emp_first_name) errors.emp_first_name = 'Enter a first name.';
    else if (values.emp_first_name.length > 30) errors.emp_first_name = 'Use 30 characters or fewer.';
    if (!values.emp_last_name) errors.emp_last_name = 'Enter a last name.';
    else if (values.emp_last_name.length > 30) errors.emp_last_name = 'Use 30 characters or fewer.';
    if (!values.admin_role) errors.admin_role = 'Choose a role.';
    if (values.emp_note.length > 2000) errors.emp_note = 'Use 2,000 characters or fewer.';
    return errors;
}

function projectTypeNotice(code) {
    return ({
        project_type_created: 'Project type added.',
        project_type_updated: 'Project type updated.',
        project_type_deleted: 'Project type deleted.',
        project_type_in_use: 'This project type is assigned to a project and cannot be deleted. Reassign the project first.',
        project_type_missing: 'That project type could not be found.',
        employee_created: 'Employee added.',
        employee_updated: 'Employee updated.',
        employee_deleted: 'Employee deleted.',
        employee_in_use: 'This employee is referenced by existing records and cannot be deleted. Keep the employee record for history.',
        employee_missing: 'That employee could not be found.',
        proposal_status_updated: 'University proposal status updated.',
        proposal_status_missing: 'That university proposal could not be found.',
        university_proposal_created: 'University proposal added.',
        university_proposal_updated: 'University proposal updated.',
        university_proposal_deleted: 'University proposal deleted.',
        university_proposal_missing: 'That university proposal could not be found.',
        duplicate_username: 'That username or email is already assigned to an employee.',
        project_created: 'Project added.',
        project_updated: 'Project updated.',
        project_deleted: 'Project deleted.',
        project_in_use: 'This project has field reports and cannot be deleted. Keep it in the system for its reporting history.',
        business_created: 'Business added.',
        business_updated: 'Business updated.',
        business_deleted: 'Business deleted.',
        business_in_use: 'This business has field reports and cannot be deleted. Keep it in the system for its reporting history.',
        partner_created: 'Partner added.',
        partner_updated: 'Partner updated.',
        partner_deleted: 'Partner deleted.',
        donor_created: 'Donor inquiry added.',
        donor_updated: 'Donor inquiry updated.',
        donor_deleted: 'Donor inquiry deleted.',
        donor_in_use: 'This inquiry has activity history and cannot be deleted.',
        report_created: 'Report added.',
        report_updated: 'Report updated.',
        report_deleted: 'Report deleted.',
        record_delete_failed: 'That record could not be deleted. Refresh and try again.'
    })[code] || '';
}

const adminResources = {
    'project-types': { table: 'project_type', id: 'project_type_id', title: 'Project types', singular: 'project type', editRoles: ['admin', 'editor'] },
    projects: { table: 'projects', id: 'project_id', title: 'Projects', singular: 'project', editRoles: ['admin', 'editor'] },
    businesses: { table: 'businesses', id: 'business_id', title: 'Businesses', singular: 'business', editRoles: ['admin', 'editor'] },
    partners: { table: 'partners', id: 'partner_id', title: 'Partners', singular: 'partner', editRoles: ['admin', 'editor'] },
    reports: { table: 'reports', id: 'report_id', title: 'Reports', singular: 'report', editRoles: ['admin', 'editor'] },
    'university-proposals': { table: 'university_project_proposal', id: 'univ_proposal_id', title: 'University project proposals', singular: 'university proposal', editRoles: ['admin', 'editor'], custom: true },
    donors: { table: 'inquiries', id: 'inquiry_id', title: 'Donor inquiries', singular: 'donor inquiry', editRoles: ['admin'], custom: true }
};

function getAdminResource(resource) {
    return Object.hasOwn(adminResources, resource) ? adminResources[resource] : null;
}

function resourceCode(resource, suffix) {
    const prefixes = {
        'project-types': 'project_type', employees: 'employee', projects: 'project',
        businesses: 'business', partners: 'partner', reports: 'report', donors: 'donor', 'university-proposals': 'university_proposal'
    };
    return `${prefixes[resource] || 'record'}_${suffix}`;
}

function canManageResource(resource, role) {
    const config = getAdminResource(resource);
    return Boolean(config && config.editRoles.includes(role));
}

function requireResourceManager(req, res, next) {
    if (!canManageResource(req.params.resource, getSessionRole(req))) {
        return res.status(403).render('admin/forbidden.ejs');
    }
    next();
}

function field(name, label, type, values, extras = {}) {
    return { name, label, type, value: values?.[name] ?? '', ...extras };
}

// Describe editable fields in one place so the shared form can render the correct controls for each table.
function fieldsForResource(resource, values, options = {}) {
    if (resource === 'project-types') return [
        field('project_type_name', 'Project type name', 'text', values, { required: true, maxLength: 100 }),
        field('project_type_description', 'Description', 'textarea', values, { required: true, maxLength: 2000 })
    ];
    if (resource === 'employees') return [
        field('emp_username', 'AWS username or email', 'text', values, { required: true, maxLength: 254 }),
        field('cognito_sub', 'AWS Cognito user ID (sub)', 'text', values, { required: true, maxLength: 80, help: 'Create the staff account in AWS first, then paste its stable user ID here.' }),
        field('emp_first_name', 'First name', 'text', values, { required: true, maxLength: 30 }),
        field('emp_last_name', 'Last name', 'text', values, { required: true, maxLength: 30 }),
        field('admin_role', 'Role', 'select', values, { required: true, options: employeeRoles.map((value) => ({ value, label: value })) }),
        field('field_access', 'Can submit field reports', 'checkbox', values, { value: values?.field_access !== false }),
        field('field_active', 'Field workspace account active', 'checkbox', values, { value: values.field_active !== false }),
        field('field_display_name', 'Field workspace display name (optional)', 'text', values, { maxLength: 100 }),
        field('emp_note', 'Staff note', 'textarea', values, { maxLength: 2000 })
    ];
    if (resource === 'projects') return [
        field('project_name', 'Project name', 'text', values, { required: true, maxLength: 100 }),
        field('date_created', 'Date created', 'date', values),
        field('latitude', 'Site latitude', 'number', values, { step: 'any', value: values.latitude ?? values.gps_location?.y }),
        field('longitude', 'Site longitude', 'number', values, { step: 'any', value: values.longitude ?? values.gps_location?.x }),
        field('pillar_id', 'Pillar', 'select', values, { required: true, placeholder: 'Choose a pillar', options: options.pillars || [] }),
        field('project_type_id', 'Project type', 'select', values, { required: true, placeholder: 'Choose a project type', options: options.projectTypes || [] }),
        field('project_description', 'Public description', 'textarea', values, { maxLength: 3000 }),
        field('photo_id', 'Project photo', 'select', values, { placeholder: 'No photo', options: options.photos || [] }),
        field('is_published', 'Show this project on the public website', 'checkbox', values, { value: values?.is_published !== false })
    ];
    if (resource === 'businesses') return [
        field('business_name', 'Business name', 'text', values, { required: true, maxLength: 100 }),
        field('project_type_id', 'Business type', 'select', values, { required: true, placeholder: 'Choose a business type', options: options.projectTypes || [] }),
        field('date_created', 'Date created', 'date', values),
        field('latitude', 'Site latitude', 'number', values, { step: 'any', value: values.latitude ?? values.gps_location?.y }),
        field('longitude', 'Site longitude', 'number', values, { step: 'any', value: values.longitude ?? values.gps_location?.x }),
        field('pillar_id', 'Pillar', 'select', values, { required: true, placeholder: 'Choose a pillar', options: options.pillars || [] }),
        field('description', 'Public description', 'textarea', values, { maxLength: 3000 }),
        field('num_jobs_created', 'Jobs created', 'number', values, { min: 0, step: '1' }),
        field('photo_id', 'Business photo', 'select', values, { placeholder: 'No photo', options: options.photos || [] }),
        field('is_published', 'Show this business on the public website', 'checkbox', values, { value: values?.is_published !== false })
    ];
    if (resource === 'partners') return [
        field('partner_name', 'Partner name', 'text', values, { required: true, maxLength: 150 }),
        field('partner_description', 'Description', 'textarea', values, { maxLength: 2000 }),
        field('website_url', 'Website URL', 'text', values, { maxLength: 1000 }),
        field('logo_url', 'Logo URL or storage path', 'text', values, { maxLength: 1000 }),
        field('logo_alt_text', 'Logo alt text', 'text', values, { maxLength: 500, help: 'For example: “Partner name logo”.' }),
        field('display_order', 'Display order', 'number', values, { min: 0, step: '1' }),
        field('is_published', 'Show this partner on the public website', 'checkbox', values, { value: values?.is_published !== false })
    ];
    if (resource === 'reports') return [
        field('category', 'Report type', 'select', values, { required: true, placeholder: 'Choose a report type', options: Object.entries(REPORT_TYPES).map(([value, config]) => ({ value, label: config.title })) }),
        field('report_title', 'Report title', 'text', values, { required: true, maxLength: 200 }),
        field('report_year', 'Report year', 'number', values, { required: true, min: 1900, max: 2200, step: '1' }),
        field('report', 'S3 object key', 'text', values, { required: true, maxLength: 1024, help: 'Enter the exact object key inside the configured reports bucket, such as annual-reports-sr&c/annual-2025.pdf. Do not enter a public URL or credentials.' }),
        field('is_published', 'Publish this report', 'checkbox', values, { value: values?.is_published === true })
    ];
    if (resource === 'university-proposals') return [
        field('univ_project_id', 'University opportunity', 'select', values, { required: true, placeholder: 'Choose an opportunity', options: options.universityProjects || [] }),
        field('contact_first_name', 'Applicant first name', 'text', values, { required: true, maxLength: 150 }),
        field('contact_last_name', 'Applicant last name', 'text', values, { required: true, maxLength: 150 }),
        field('email', 'Applicant email', 'email', values, { required: true, maxLength: 254 }),
        field('contact_phone_number', 'Applicant phone', 'tel', values, { maxLength: 80 }),
        field('proposal_title', 'Proposal title', 'text', values, { required: true, maxLength: 200 }),
        field('proposal_pillar', 'Pillar', 'select', values, { required: true, placeholder: 'Choose a pillar', options: Object.values(PILLAR_OPTIONS).map(value => ({ value, label: value })) }),
        field('proposal_description', 'Proposal description', 'textarea', values, { required: true, maxLength: 5000 }),
        field('contact_note', 'Admin note', 'textarea', values, { maxLength: 2000, help: 'Internal contact note stored with the applicant record.' }),
        field('univ_project_proposal', 'Proposal document S3 key', 'text', values, { required: true, maxLength: 1024, help: 'Enter the existing object key in the university proposals bucket. This form edits the Aurora reference; it does not upload a file.' }),
        field('contact_consent', 'Applicant allowed SR&C to contact them', 'checkbox', values),
        field('proposal_status', 'Status', 'select', values, { required: true, options: [
            { value: 'open', label: 'Open' }, { value: 'in_review', label: 'In review' },
            { value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }
        ] })
    ];
    if (resource === 'donors') return [
        field('inquiry_type', 'Donor type', 'select', values, { required: true, options: [{ value: 'donor', label: 'Donor' }, { value: 'funder', label: 'Funder' }] }),
        field('contact_first_name', 'First name', 'text', values, { required: true, maxLength: 100 }),
        field('contact_last_name', 'Last name', 'text', values, { required: true, maxLength: 100 }),
        field('email', 'Email', 'email', values, { required: true, maxLength: 254 }),
        field('contact_phone_number', 'Phone', 'tel', values, { required: true, maxLength: 80 }),
        field('organization', 'Organization (if applicable)', 'text', values, { maxLength: 100 }),
        field('organization_role', 'Role (if applicable)', 'text', values, { maxLength: 200 }),
        field('country_code', 'Country', 'select', values, { required: true, placeholder: 'Choose a country', options: [
            ...COUNTRY_OPTIONS.map((value) => ({ value, label: value })),
            { value: 'other', label: 'Other' }
        ] }),
        field('other_country', 'Other country (if selected above)', 'text', values, { maxLength: 100 }),
        field('state_province', 'State/province', 'text', values, { maxLength: 100 }),
        field('giving_range', 'Approximate giving range (USD)', 'select', values, { options: GIVING_RANGE_OPTIONS.map((value) => ({ value, label: value })), placeholder: 'Choose a range or leave blank' }),
        field('pillar_code', 'Pillar of interest', 'select', values, { required: true, placeholder: 'Choose one pillar', options: Object.entries(PILLAR_OPTIONS).map(([value, label]) => ({ value, label })) }),
        field('support_type_code', 'Type of support', 'select', values, { required: true, placeholder: 'Choose one type of support', options: Object.entries(SUPPORT_TYPE_OPTIONS).map(([value, label]) => ({ value, label })) }),
        field('status', 'Status', 'select', values, { required: true, options: ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'].map((value) => ({ value, label: value })) }),
        field('inquiry_message', 'Message', 'textarea', values, { maxLength: 5000 }),
        field('contact_consent', 'The contact gave permission for SR&C to contact them', 'checkbox', values),
        field('newsletter_opt_in', 'The contact opted in to occasional updates', 'checkbox', values)
    ];
    return [];
}

function photoIdValue(value, errors) {
    const photoId = typeof value === 'string' ? value.trim() : '';
    if (photoId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(photoId)) {
        errors.photo_id = 'Choose a photo from the library.';
        return null;
    }
    return photoId || null;
}

// Normalize request fields and collect validation errors before sending any writes to PostgreSQL.
function parseAdminRecord(resource, body = {}) {
    const values = {};
    const errors = {};
    if (['projects', 'businesses'].includes(resource)) {
        const latitude = String(body.latitude ?? '').trim();
        const longitude = String(body.longitude ?? '').trim();
        values.latitude = latitude;
        values.longitude = longitude;
        if (latitude || longitude) {
            if (!latitude || !Number.isFinite(Number(latitude)) || Math.abs(Number(latitude)) > 90) {
                errors.latitude = 'Enter a latitude between -90 and 90.';
            }
            if (!longitude || !Number.isFinite(Number(longitude)) || Math.abs(Number(longitude)) > 180) {
                errors.longitude = 'Enter a longitude between -180 and 180.';
            }
        }
    }
    const stringValue = (key, max, label, required = false) => {
        const value = typeof body[key] === 'string' ? body[key].trim() : '';
        if (required && !value) errors[key] = `Enter ${label.toLowerCase()}.`;
        else if (value.length > max) errors[key] = `Use ${max} characters or fewer.`;
        values[key] = value;
        return value;
    };
    const idValue = (key, label, required = false) => {
        const value = typeof body[key] === 'string' ? body[key].trim() : '';
        if (required && !validRecordId(value)) errors[key] = `Choose a valid ${label.toLowerCase()}.`;
        values[key] = value;
        return value;
    };
    const urlValue = (key, label, required = false) => {
        const value = stringValue(key, 1000, label, required);
        if (value) {
            try {
                const parsed = new URL(value, 'https://srca.invalid');
                const siteRelative = value.startsWith('/') && !value.startsWith('//');
                if (!['http:', 'https:'].includes(parsed.protocol) || (!siteRelative && !/^https?:\/\//i.test(value))) {
                    errors[key] = `Enter a valid ${label.toLowerCase()} or a site-relative path.`;
                }
            } catch { errors[key] = `Enter a valid ${label.toLowerCase()}.`; }
        }
        return value;
    };

    if (resource === 'project-types') {
        const result = projectTypeFormValues(body);
        return { values: result, errors: validateProjectType(result) };
    }
    if (resource === 'employees') {
        values.emp_username = stringValue('emp_username', 254, 'Username or email', true);
        values.cognito_sub = stringValue('cognito_sub', 80, 'AWS Cognito user ID', true);
        values.emp_first_name = stringValue('emp_first_name', 30, 'First name', true);
        values.emp_last_name = stringValue('emp_last_name', 30, 'Last name', true);
        values.admin_role = normalizeEmployeeRole(body.admin_role);
        if (!values.admin_role) errors.admin_role = 'Choose a role.';
        values.emp_note = stringValue('emp_note', 2000, 'Staff note');
        values.field_access = body.field_access === 'true' || body.field_access === 'on';
        values.field_active = body.field_active === 'true' || body.field_active === 'on';
        values.field_display_name = stringValue('field_display_name', 100, 'Field workspace display name') || null;
        if (values.cognito_sub && !/^[a-zA-Z0-9-]{8,80}$/.test(values.cognito_sub)) errors.cognito_sub = 'Enter the stable AWS Cognito user ID.';
        return { values, errors };
    }
    if (resource === 'projects') {
        values.project_name = stringValue('project_name', 100, 'Project name', true);
        values.date_created = stringValue('date_created', 10, 'Creation date') || null;
        if (values.date_created && !validAdminDate(values.date_created)) errors.date_created = 'Enter a valid creation date.';
        values.pillar_id = idValue('pillar_id', 'Pillar', true);
        values.project_type_id = idValue('project_type_id', 'Project type', true);
        values.project_description = stringValue('project_description', 3000, 'Description');
        values.photo_id = photoIdValue(body.photo_id, errors);
        values.is_published = body.is_published === 'true' || body.is_published === 'on';
        return { values, errors };
    }
    if (resource === 'businesses') {
        values.business_name = stringValue('business_name', 100, 'Business name', true);
        values.project_type_id = idValue('project_type_id', 'Business type', true);
        values.date_created = stringValue('date_created', 10, 'Creation date') || null;
        if (values.date_created && !validAdminDate(values.date_created)) errors.date_created = 'Enter a valid creation date.';
        values.pillar_id = idValue('pillar_id', 'Pillar', true);
        values.description = stringValue('description', 3000, 'Description');
        const jobs = typeof body.num_jobs_created === 'string' ? body.num_jobs_created.trim() : '';
        values.num_jobs_created = jobs === '' ? null : Number(jobs);
        if (jobs !== '' && (!Number.isInteger(values.num_jobs_created) || values.num_jobs_created < 0)) errors.num_jobs_created = 'Enter a whole number of zero or more.';
        values.photo_id = photoIdValue(body.photo_id, errors);
        values.is_published = body.is_published === 'true' || body.is_published === 'on';
        return { values, errors };
    }
    if (resource === 'partners') {
        values.partner_name = stringValue('partner_name', 150, 'Partner name', true);
        values.partner_description = stringValue('partner_description', 2000, 'Description');
        values.website_url = urlValue('website_url', 'Website URL');
        values.logo_url = urlValue('logo_url', 'Logo URL');
        values.logo_alt_text = stringValue('logo_alt_text', 500, 'Logo alt text');
        if (values.logo_url && !values.logo_alt_text) errors.logo_alt_text = 'Add alt text for this logo.';
        const order = typeof body.display_order === 'string' ? body.display_order.trim() : '';
        values.display_order = order === '' ? 0 : Number(order);
        if (!Number.isInteger(values.display_order) || values.display_order < 0) errors.display_order = 'Enter a whole number of zero or more.';
        values.is_published = body.is_published === 'true' || body.is_published === 'on';
        return { values, errors };
    }
    if (resource === 'reports') {
        values.category = Object.hasOwn(REPORT_TYPES, body.category) ? body.category : '';
        if (!values.category) errors.category = 'Choose annual, financial, or governance.';
        values.report_title = stringValue('report_title', 200, 'Report title', true);
        const year = typeof body.report_year === 'string' ? body.report_year.trim() : '';
        values.report_year = year === '' ? null : Number(year);
        if (!Number.isInteger(values.report_year) || values.report_year < 1900 || values.report_year > 2200) errors.report_year = 'Enter a valid four-digit year.';
        values.report = stringValue('report', 1024, 'S3 object key', true);
        if (values.report && (values.report.startsWith('/') || values.report.split('/').includes('..') || values.report.includes('://') || values.report.includes('\\'))) {
            errors.report = 'Enter an object key path inside the configured bucket, without a URL or parent-directory segments.';
        }
        values.is_published = body.is_published === 'true' || body.is_published === 'on';
        return { values, errors };
    }
    if (resource === 'university-proposals') {
        values.univ_project_id = idValue('univ_project_id', 'University opportunity', true);
        values.contact_first_name = stringValue('contact_first_name', 150, 'Applicant first name', true);
        values.contact_last_name = stringValue('contact_last_name', 150, 'Applicant last name', true);
        values.email = stringValue('email', 254, 'Applicant email', true).toLowerCase();
        if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.email = 'Enter a valid email address.';
        values.contact_phone_number = stringValue('contact_phone_number', 80, 'Applicant phone');
        values.proposal_title = stringValue('proposal_title', 200, 'Proposal title', true);
        values.proposal_pillar = stringValue('proposal_pillar', 100, 'Pillar', true);
        if (!Object.values(PILLAR_OPTIONS).includes(values.proposal_pillar)) errors.proposal_pillar = 'Choose one of SR&C’s three pillars.';
        values.proposal_description = stringValue('proposal_description', 5000, 'Proposal description', true);
        values.contact_note = stringValue('contact_note', 2000, 'Admin note');
        values.univ_project_proposal = stringValue('univ_project_proposal', 1024, 'Proposal document S3 key', true);
        if (values.univ_project_proposal && (values.univ_project_proposal.startsWith('/') || values.univ_project_proposal.split('/').includes('..') || values.univ_project_proposal.includes('://') || values.univ_project_proposal.includes('\\'))) {
            errors.univ_project_proposal = 'Enter an S3 object key, not a URL or parent-directory path.';
        }
        values.contact_consent = body.contact_consent === 'true' || body.contact_consent === 'on';
        values.proposal_status = ['open', 'in_review', 'accepted', 'rejected'].includes(body.proposal_status) ? body.proposal_status : '';
        if (!values.proposal_status) errors.proposal_status = 'Choose a valid proposal status.';
        return { values, errors };
    }
    if (resource === 'donors') {
        values.inquiry_type = ['donor', 'funder'].includes(body.inquiry_type) ? body.inquiry_type : '';
        if (!values.inquiry_type) errors.inquiry_type = 'Choose donor or funder.';
        values.contact_first_name = stringValue('contact_first_name', 100, 'First name', true);
        values.contact_last_name = stringValue('contact_last_name', 100, 'Last name', true);
        values.email = stringValue('email', 254, 'Email', true).toLowerCase();
        if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.email = 'Enter a valid email address.';
        values.contact_phone_number = stringValue('contact_phone_number', 80, 'Phone', true);
        values.organization = stringValue('organization', 100, 'Organization');
        values.organization_role = stringValue('organization_role', 200, 'Role');
        values.country_code = stringValue('country_code', 100, 'Country', true);
        values.other_country = stringValue('other_country', 100, 'Other country');
        if (values.country_code !== 'other' && !COUNTRY_OPTIONS.includes(values.country_code)) errors.country_code = 'Choose one of the available countries.';
        if (values.country_code === 'other' && !values.other_country) errors.other_country = 'Enter the country name.';
        values.country = values.country_code === 'other' ? values.other_country : values.country_code;
        values.state_province = stringValue('state_province', 100, 'State/province');
        values.giving_range = stringValue('giving_range', 40, 'Giving range');
        values.pillar_code = Object.hasOwn(PILLAR_OPTIONS, body.pillar_code) ? body.pillar_code : '';
        if (!values.pillar_code) errors.pillar_code = 'Choose one pillar.';
        values.support_type_code = Object.hasOwn(SUPPORT_TYPE_OPTIONS, body.support_type_code) ? body.support_type_code : '';
        if (!values.support_type_code) errors.support_type_code = 'Choose one type of support.';
        values.status = ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'].includes(body.status) ? body.status : '';
        if (!values.status) errors.status = 'Choose a status.';
        values.inquiry_message = stringValue('inquiry_message', 5000, 'Inquiry note');
        values.contact_consent = body.contact_consent === 'true' || body.contact_consent === 'on';
        values.newsletter_opt_in = body.newsletter_opt_in === 'true' || body.newsletter_opt_in === 'on';
        return { values, errors };
    }
    return { values, errors: { general: 'Unknown record type.' } };
}

// set up bodyParser
// Parse HTML form submissions and JSON before the application routes receive them.
app.use(bodyParser.urlencoded({extended: true}));
app.use(bodyParser.json());

// Field submissions and their review interface use the field_app schema and
// have their own Cognito-backed sessions. Mount review before the public-site
// admin session so the two admin areas do not share a session cookie.
const missingFieldSettings = ['DATABASE_URL', 'APP_ORIGIN', 'COGNITO_DOMAIN',
    'COGNITO_CLIENT_ID', 'SESSION_SECRET'].filter(name => !process.env[name]);
if (!missingFieldSettings.length) {
    const createFieldAuth = require('./field/auth');
    const createFieldRoutes = require('./field/routes');
    // Elastic Beanstalk terminates HTTPS at the proxy. Field cookies follow the
    // public origin even when NODE_ENV has not been set to production.
    if (new URL(process.env.APP_ORIGIN).protocol === 'https:') app.set('trust proxy', 1);
    app.use(['/fieldapp', '/admin/field-records'], fieldRequest);
    const { field, admin: fieldReview } = createFieldRoutes(db, createFieldAuth(db, process.env));
    app.use('/fieldapp', field);
    app.use('/admin/field-records', fieldReview);
    app.use(['/fieldapp', '/admin/field-records'], (error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (error.code === 'LIMIT_FILE_SIZE') return res.sendStatus(413);
        if (error instanceof multer.MulterError) return res.sendStatus(422);
        console.error('Field app request failed:', error.code || error.name);
        res.sendStatus(500);
    });
} else {
    app.use('/fieldapp', (req, res) => {
        const message = 'Field sync is unavailable until database access and staff sign-in are configured.';
        const details = process.env.NODE_ENV === 'production' ? '' :
            '\nMissing settings: ' + missingFieldSettings.join(', ');
        res.status(503).type('text').send(message + details);
    });
    app.use('/admin/field-records', (req, res) => {
        res.status(503).send('Field review is unavailable until database access and staff sign-in are configured.');
    });
}

// Admin sessions are short-lived and use HttpOnly cookies. Configure SESSION_SECRET
// for deployments; the random local fallback intentionally invalidates sessions on restart.
const sessionSecret = process.env.SESSION_SECRET ||
    (process.env.NODE_ENV === 'production' ? null : process.env.SECRET || crypto.randomBytes(32).toString('hex'));
if (!sessionSecret) {
    throw new Error('SESSION_SECRET must be set in production');
}
// Mount the admin session separately from field authentication so each browser workflow uses its own cookie.
app.use('/admin', session({
    name: 'srca.admin',
    secret: sessionSecret,
    store: db ? new KnexAdminSessionStore(db) : undefined,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 8 * 60 * 60 * 1000
    }
}));

const siteVisitorAnalytics = createSiteVisitorAnalytics({
    secret: sessionSecret,
    region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2',
    environment: process.env.SITE_VISITOR_METRIC_ENV || 'production'
});
app.use(siteVisitorAnalytics.visitorMiddleware);

// The tutorial's allowlist keeps the geocoder limited to the country visitors
// can browse. Cache the single result so repeated map loads do not re-query Nominatim.
const mapCountries = { 'Solomon Islands': { zoom: 5, countryCode: 'sb' } };
let cachedCountryLocation;
let cachedCountryBoundary;
let countryLookupPromise;

// Resolve the country geometry used for map framing and for filtering impact locations.
async function getCountryDetails(country) {
    if (cachedCountryLocation && cachedCountryBoundary) {
        return { location: cachedCountryLocation, boundary: cachedCountryBoundary };
    }
    if (countryLookupPromise) return countryLookupPromise;

    countryLookupPromise = (async () => {
        const config = mapCountries[country];
        if (!config) throw new Error('Invalid country');

        const geocodeUrl = new URL('https://nominatim.openstreetmap.org/search');
        geocodeUrl.search = new URLSearchParams({
            country,
            countrycodes: config.countryCode,
            addressdetails: '1',
            format: 'jsonv2',
            limit: '1',
            polygon_geojson: '1',
            polygon_threshold: '0.001'
        });
        if (process.env.NOMINATIM_EMAIL) {
            geocodeUrl.searchParams.set('email', process.env.NOMINATIM_EMAIL);
        }

        const response = await fetch(geocodeUrl, {
            headers: {
                'User-Agent': 'SolomonRiseAndCareWebsite/1.0',
                'Accept-Language': 'en'
            },
            signal: AbortSignal.timeout(20000)
        });
        if (!response.ok) throw new Error('Map location service is unavailable');

        const places = await response.json();
        // `countrycodes` above already hard-filters the result to Solomon Islands.
        // Avoid relying on `address.country_code`, which is omitted by some
        // Nominatim installations even when address details are requested.
        const place = places.find((result) =>
            ['Polygon', 'MultiPolygon'].includes(result.geojson?.type)
        );
        if (!place) throw new Error('Country boundary was not found');

        const location = {
            name: country,
            lat: Number(place.lat),
            lon: Number(place.lon),
            zoom: config.zoom
        };
        if (!Number.isFinite(location.lat) || !Number.isFinite(location.lon)) {
            throw new Error('Country location service returned invalid coordinates');
        }

        cachedCountryLocation = location;
        cachedCountryBoundary = place.geojson;
        return { location, boundary: cachedCountryBoundary };
    })();

    try {
        return await countryLookupPromise;
    } finally {
        countryLookupPromise = null;
    }
}

function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
        const [x1, y1] = ring[previous];
        const [x2, y2] = ring[index];
        const cross = (lon - x1) * (y2 - y1) - (lat - y1) * (x2 - x1);
        if (Math.abs(cross) < 1e-10 &&
            lon >= Math.min(x1, x2) - 1e-10 && lon <= Math.max(x1, x2) + 1e-10 &&
            lat >= Math.min(y1, y2) - 1e-10 && lat <= Math.max(y1, y2) + 1e-10) {
            return true;
        }
        if ((y1 > lat) !== (y2 > lat) &&
            lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) {
            inside = !inside;
        }
    }
    return inside;
}

function pointInCountryBoundary(lon, lat, boundary) {
    const polygons = boundary?.type === 'Polygon'
        ? [boundary.coordinates]
        : boundary?.type === 'MultiPolygon'
            ? boundary.coordinates
            : [];

    return polygons.some((rings) =>
        rings.length > 0 &&
        pointInRing(lon, lat, rings[0]) &&
        !rings.slice(1).some((hole) => pointInRing(lon, lat, hole))
    );
}

app.get('/api/country', async (req, res) => {
    const country = req.query.country;

    if (typeof country !== 'string' || !Object.hasOwn(mapCountries, country)) {
        return res.status(400).json({ error: 'Invalid country' });
    }

    try {
        const details = await getCountryDetails(country);
        return res.json({ ...details.location, boundary: details.boundary });
    } catch (error) {
        console.error('Unable to retrieve map location:', error.message);
        return res.status(502).json({ error: error.message || 'Unable to retrieve map location' });
    }
});

// Map data contract: [{ id, type, name, summary, lat, lon, country }].
// Keep the API normalized so the map does not depend on the Aurora schema shape.
// Build public pins from published sites and use approved field report coordinates when available.
app.get('/api/impact-locations', async (req, res) => {
    const country = req.query.country;
    if (country !== 'Solomon Islands') {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (!db) {
        return res.json({ locations: [], source: 'database-not-configured' });
    }

    try {
        // The current schema stores coordinates as PostgreSQL points, not as a
        // country field. Use the cached country polygon to keep only sites and
        // approved report locations that fall inside the Solomon Islands.
        const { boundary } = await getCountryDetails(country);
        const { rows } = await db.raw(`
            WITH public_work AS (
                SELECT
                    p.project_id::text AS entity_id,
                    'project'::text AS type,
                    p.project_name AS name,
                    p.project_description AS summary,
                    pillar.pillar_name AS pillar,
                    COALESCE(latest_report.gps_location, p.gps_location) AS gps_location
                FROM public.projects AS p
                LEFT JOIN public.project_type AS project_type ON project_type.project_type_id = p.project_type_id
                LEFT JOIN public.pillars AS pillar ON pillar.pillar_id = project_type.pillar_id
                LEFT JOIN LATERAL (
                    SELECT fr.gps_location
                    FROM public.field_record AS fr
                    WHERE fr.project_id = p.project_id
                      AND LOWER(fr.review_status) = 'approved'
                      AND fr.gps_location IS NOT NULL
                    ORDER BY fr.entry_date DESC NULLS LAST, fr.field_record_id DESC
                    LIMIT 1
                ) AS latest_report ON true
                WHERE p.is_published = true

                UNION ALL

                SELECT
                    b.business_id::text AS entity_id,
                    'business'::text AS type,
                    b.business_name AS name,
                    b.description AS summary,
                    'Job creation'::text AS pillar,
                    COALESCE(latest_report.gps_location, b.gps_location) AS gps_location
                FROM public.businesses AS b
                LEFT JOIN LATERAL (
                    SELECT fr.gps_location
                    FROM public.field_record AS fr
                    WHERE fr.business_id = b.business_id
                      AND LOWER(fr.review_status) = 'approved'
                      AND fr.gps_location IS NOT NULL
                    ORDER BY fr.entry_date DESC NULLS LAST, fr.field_record_id DESC
                    LIMIT 1
                ) AS latest_report ON true
                WHERE b.is_published = true
            )
            SELECT
                type || ':' || entity_id AS id,
                type,
                pillar,
                name,
                COALESCE(summary, '') AS summary,
                (gps_location)[0] AS lon,
                (gps_location)[1] AS lat
            FROM public_work
            WHERE gps_location IS NOT NULL
            ORDER BY type, name
        `);

        const locations = rows.map((row) => ({
            id: String(row.id),
            type: row.type,
            pillar: row.pillar || 'Other',
            name: row.name,
            summary: row.summary || '',
            lat: Number(row.lat),
            lon: Number(row.lon),
            country
        })).filter((location) =>
            ['project', 'business'].includes(location.type) &&
            location.name &&
            Number.isFinite(location.lat) &&
            Number.isFinite(location.lon) &&
            pointInCountryBoundary(location.lon, location.lat, boundary)
        );

        return res.json({ locations, source: 'database' });
    } catch (error) {
        console.error('Unable to load impact locations:', error.message);
        return res.status(500).json({ error: 'Unable to load impact locations' });
    }
});

// Public pages use database content when configured and retain static fallbacks otherwise.
app.get('/', async (req, res) => {
    if (!db) return res.render('index.ejs');
    try {
        return res.render('index.ejs', await getHomeContent(db));
    } catch (error) {
        console.error('Unable to load home page content:', error.message);
        return res.render('index.ejs');
    }
});

// Read the hosted sign-in settings used to initiate and complete the admin OAuth flow.
function cognitoAdminConfig() {
    if (!process.env.APP_ORIGIN || !process.env.COGNITO_DOMAIN || !process.env.COGNITO_CLIENT_ID) return null;
    try {
        const appOrigin = new URL(process.env.APP_ORIGIN).origin;
        const cognitoOrigin = new URL(process.env.COGNITO_DOMAIN).origin;
        if (!cognitoOrigin.startsWith('https://')) return null;
        if (process.env.NODE_ENV === 'production' && !appOrigin.startsWith('https://')) return null;
        return {
            appOrigin,
            cognitoOrigin,
            clientId: process.env.COGNITO_CLIENT_ID,
            clientSecret: process.env.COGNITO_CLIENT_SECRET || '',
            callbackUrl: `${appOrigin}/admin/auth/callback`
        };
    } catch {
        return null;
    }
}

function stringMatches(expectedValue, candidateValue) {
    if (typeof candidateValue !== 'string') return false;
    const expected = Buffer.from(String(expectedValue || ''));
    const candidate = Buffer.from(candidateValue);
    return expected.length > 0 && expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

function saveSession(req) {
    return new Promise((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
}

function regenerateSession(req) {
    return new Promise((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
}

app.get('/admin/login', async (req, res) => {
    if (req.session?.loggedIn) return res.redirect(safeAdminReturnTo(req.query.returnTo));
    req.session.adminReturnTo = safeAdminReturnTo(req.query.returnTo || req.session?.adminReturnTo);
    await saveSession(req);
    res.render('admin/login.ejs', {
        loginError: req.query.error === 'access' ? 'Your account does not have an Admin, Editor, or Viewer role.' : '',
        signInConfigured: Boolean(cognitoAdminConfig())
    });
});

// Start the OAuth redirect and store the state and PKCE verifier in the session for the callback.
app.get('/admin/auth/login', async (req, res) => {
    const workspaceSwitch = req.query.workspaceSwitch === '1';
    if (workspaceSwitch && req.session?.loggedIn) return res.redirect('/admin/dashboard');
    const config = cognitoAdminConfig();
    if (!config) return res.status(503).render('admin/login.ejs', {
        loginError: 'Admin sign-in is not configured. Set APP_ORIGIN, COGNITO_DOMAIN, and COGNITO_CLIENT_ID.',
        signInConfigured: false
    });

    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    req.session.oauthState = state;
    req.session.oauthVerifier = verifier;
    req.session.oauthReturnTo = workspaceSwitch ? '/admin/dashboard'
        : safeAdminReturnTo(req.session.adminReturnTo || req.query.returnTo);
    await saveSession(req);

    const authorizeUrl = new URL('/oauth2/authorize', config.cognitoOrigin);
    authorizeUrl.search = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: config.callbackUrl,
        scope: 'openid',
        state,
        code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    });
    // Let Cognito reuse its browser session when staff switch workspaces.
    if (!workspaceSwitch) authorizeUrl.searchParams.set('prompt', 'login');
    return res.redirect(authorizeUrl.toString());
});

// Check the callback against the original login request before establishing an admin session.
app.get('/admin/auth/callback', async (req, res) => {
    const returnTo = safeAdminReturnTo(req.session?.oauthReturnTo);
    const config = cognitoAdminConfig();
    const { code, state, error } = req.query;
    if (error || !config || typeof code !== 'string' || !stringMatches(req.session?.oauthState, state)) {
        return res.status(400).render('admin/login.ejs', {
            loginError: 'Sign-in could not be verified. Please start again.',
            signInConfigured: Boolean(config)
        });
    }

    try {
        const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
        if (config.clientSecret) {
            headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`;
        }
        const tokenResponse = await fetch(`${config.cognitoOrigin}/oauth2/token`, {
            method: 'POST',
            headers,
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                client_id: config.clientId,
                code,
                redirect_uri: config.callbackUrl,
                code_verifier: req.session.oauthVerifier
            }),
            signal: AbortSignal.timeout(12000)
        });
        if (!tokenResponse.ok) {
            const tokenError = await tokenResponse.json().catch(() => ({}));
            const errorCode = typeof tokenError.error === 'string' ? tokenError.error : 'unknown_error';
            throw new Error(`Cognito token exchange failed (HTTP ${tokenResponse.status}, ${errorCode}).`);
        }
        const tokens = await tokenResponse.json();
        const userInfoResponse = await fetch(`${config.cognitoOrigin}/oauth2/userInfo`, {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
            signal: AbortSignal.timeout(12000)
        });
        if (!userInfoResponse.ok) throw new Error('The identity provider could not verify this account.');
        const userInfo = await userInfoResponse.json();
        const employee = db && userInfo.sub
            ? await db('employees').select('employee_id', 'admin_role', 'account_status').where({ cognito_sub: userInfo.sub }).first()
            : null;
        const role = String(employee?.admin_role || '').trim().toLowerCase();
        if (!employee || employee.account_status !== 'approved' || !['admin', 'editor', 'viewer'].includes(role)) {
            return res.redirect('/admin/login?error=access');
        }

        await regenerateSession(req);
        req.session.loggedIn = true;
        req.session.employeeId = String(employee.employee_id);
        req.session.adminRole = role;
        req.session.cookie.maxAge = 8 * 60 * 60 * 1000;
        await saveSession(req);
        return res.redirect(returnTo);
    } catch (authError) {
        console.error('Admin sign-in failed:', authError.message);
        return res.status(401).render('admin/login.ejs', {
            loginError: 'Sign-in failed. Please try again or contact an administrator.',
            signInConfigured: Boolean(config)
        });
    }
});

app.post('/admin/logout', requireLogin, requireAdminCsrf, async (req, res) => {
    req.session.destroy((error) => {
        if (error) return res.status(500).send('Unable to end the admin session.');
        res.clearCookie('srca.admin', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/'
        });
        return res.redirect('/admin/login');
    });
});

// Role-specific admin pages use the same Cognito-backed session, mounted after
// the public login and logout endpoints so those remain reachable.
app.use('/admin/inquiries/export', requireLogin, requireAdminRoles('admin'))
app.use('/admin', createAdminWorkspace({
    db,
    siteVisitorAnalytics,
    requireLogin,
    requireAdminRoles,
    requireAdminCsrf,
    csrfToken: ensureAdminCsrfToken
}));

// Load lookup values needed for relationship fields in the shared admin forms.
async function formOptionsFor(resource) {
    const options = {};
    if (['projects', 'businesses'].includes(resource)) {
        const allowedPillars = resource === 'projects' ? ['Education', 'Basic Human Needs'] : ['Job Creation'];
        options.pillars = await db('pillars').whereIn('pillar_name', allowedPillars)
            .select('pillar_id as value', 'pillar_name as label').orderBy('pillar_name');
        options.projectTypes = await db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
            .whereIn('p.pillar_name', allowedPillars).where('t.is_active', true)
            .select('t.project_type_id as value', 't.project_type_name as label').orderBy('t.project_type_name');
        options.photos = await db('photo_library')
            .whereNot('s3_file_key', 'like', 'field-photos/%')
            .whereNot('s3_file_key', 'like', '%/field-photos/%')
            .select('photo_id as value', 's3_file_key', 'alt_text')
            .orderBy('s3_file_key')
            .then(rows => rows.map(photo => ({
                value: photo.value,
                label: `${photo.s3_file_key.split('/').pop()}${photo.alt_text ? ` — ${photo.alt_text}` : ''}`
            })));
    }
    if (resource === 'university-proposals') {
        options.universityProjects = await db('university_projects')
            .select('univ_project_id as value', 'univ_project_title as label')
            .orderBy('univ_project_title');
    }
    return options;
}

async function findReportPageId(category) {
    const config = REPORT_TYPES[category];
    if (!config) throw new Error('Choose a valid report category.');

    // Existing report rows already carry the page_id for their category. Use
    // that mapping first so report management does not depend on a separate
    // page table being present in every environment.
    const existingReport = await db('reports')
        .select('page_id')
        .where({ category })
        .first();
    if (existingReport) return existingReport.page_id;

    const normalize = (value) => String(value || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
    const routeName = normalize(config.pageName);
    const displayName = normalize(config.title);
    let candidates;
    try {
        candidates = await db('pages').select('page_id', 'page_name');
    } catch (error) {
        if (error.code === '42P01') {
            throw new Error(`Add a report or a page record named "${config.pageName}" before adding this report.`);
        }
        throw error;
    }
    const matchingPages = candidates.filter((page) => {
        const pageName = normalize(page.page_name);
        return pageName === routeName || pageName === displayName;
    });
    const page = matchingPages.find((candidate) => normalize(candidate.page_name) === routeName) || matchingPages[0];

    if (!page) {
        throw new Error(`Add a page record named "${config.pageName}" (or "${config.title}") before adding this report.`);
    }
    return page.page_id;
}

async function renderAdminRecordForm(req, res, { resource, record = {}, fieldErrors = {}, formError = '', status = 200 }) {
    const config = getAdminResource(resource);
    const options = await formOptionsFor(resource);
    const isEdit = Boolean(record[config.id]);
    return res.status(status).render('admin/record-form.ejs', {
        pageTitle: `${isEdit ? 'Edit' : 'Add'} ${config.singular}`,
        resourceTitle: config.title,
        resourceId: resource,
        formAction: isEdit ? `/admin/manage/${resource}/${record[config.id]}` : `/admin/manage/${resource}`,
        submitLabel: isEdit ? 'Save changes' : `Add ${config.singular}`,
        fields: fieldsForResource(resource, record, options),
        fieldErrors,
        formError,
        cancelUrl: `/admin/tables#${resource}-table`,
        csrfToken: ensureAdminCsrfToken(req)
    });
}

async function fetchUniversityProposal(proposalId) {
    return db('university_project_proposal as upp')
        .join('university_contact as uc', 'uc.univ_proposal_id', 'upp.univ_proposal_id')
        .join('contact as c', 'c.contact_id', 'uc.contact_id')
        .where('upp.univ_proposal_id', proposalId)
        .select(
            'upp.univ_proposal_id', 'upp.univ_project_id', 'upp.proposal_title', 'upp.proposal_pillar',
            'upp.proposal_description', 'upp.proposal_status', 'upp.contact_consent', 'upp.univ_project_proposal',
            'c.contact_first_name', 'c.contact_last_name', 'c.email', 'c.contact_phone_number', 'c.contact_note'
        )
        .first();
}

async function fetchDonorInquiry(inquiryId) {
    const record = await db('inquiries as i')
        .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .join('contact as c', 'c.contact_id', 'ic.contact_id')
        .leftJoin('inquiry_pillar as ip', 'ip.inquiry_id', 'i.inquiry_id')
        .leftJoin('pillars as p', 'p.pillar_id', 'ip.pillar_id')
        .leftJoin('inquiry_support as isup', 'isup.inquiry_id', 'i.inquiry_id')
        .leftJoin('support_type as st', 'st.support_type_id', 'isup.support_type_id')
        .where('i.inquiry_id', inquiryId)
        .whereIn('i.inquiry_type', ['donor', 'funder'])
        .select(
            'i.inquiry_id', 'i.inquiry_type', 'i.inquiry_message', 'i.status', 'i.country', 'i.state_province',
            'i.organization', 'i.organization_role', 'i.giving_range', 'i.contact_consent', 'i.newsletter_opt_in',
            'p.pillar_name', 'st.support_type', 'c.contact_id', 'c.contact_first_name', 'c.contact_last_name',
            'c.email', 'c.contact_phone_number'
        )
        .first();
    if (!record) return record;
    record.pillar_code = Object.entries(PILLAR_OPTIONS).find(([, label]) => label === record.pillar_name)?.[0] || '';
    record.support_type_code = Object.entries(SUPPORT_TYPE_OPTIONS).find(([, label]) => label === record.support_type)?.[0] || '';
    if (COUNTRY_OPTIONS.includes(record.country)) {
        record.country_code = record.country;
        record.other_country = '';
    } else {
        record.country_code = record.country ? 'other' : '';
        record.other_country = record.country || '';
    }
    return record;
}

// All signed-in staff can view the workspace. Viewer accounts see read-only tables.
app.get(['/admin', '/admin/tables'], requireLogin, async (req, res) => {
    const role = getSessionRole(req);
    const tableLoadErrors = {};
    const loadTableRows = async (key, query) => {
        try {
            return await query();
        } catch (error) {
            tableLoadErrors[key] = 'This table could not be loaded. Check the database connection and required table columns.';
            console.error(`Unable to load admin table ${key}:`, error.message);
            return [];
        }
    };

    try {
        const [projectTypes, employees, projects, businesses, partners] = await Promise.all([
            loadTableRows('project-types', () => db('project_type').select('project_type_id', 'project_type_name', 'project_type_description').orderBy('project_type_name')),
            loadTableRows('employees', () => db('employees').select('employee_id', 'emp_username', 'emp_first_name', 'emp_last_name', 'admin_role').orderBy('emp_last_name').orderBy('emp_first_name')),
            loadTableRows('projects', () => db('projects as p').leftJoin('pillars as pi', 'pi.pillar_id', 'p.pillar_id').leftJoin('project_type as pt', 'pt.project_type_id', 'p.project_type_id')
                .select('p.project_id', 'p.project_name', 'pi.pillar_name', 'pt.project_type_name', 'p.is_published').orderBy('p.project_name')),
            loadTableRows('businesses', () => db('businesses as b').leftJoin('pillars as pi', 'pi.pillar_id', 'b.pillar_id')
                .leftJoin('project_type as pt', 'pt.project_type_id', 'b.project_type_id')
                .select('b.business_id', 'b.business_name', 'pi.pillar_name', 'pt.project_type_name', 'b.num_jobs_created', 'b.is_published').orderBy('b.business_name')),
            loadTableRows('partners', () => db('partners').select('partner_id', 'partner_name', 'website_url', 'is_published', 'display_order').orderBy('display_order').orderBy('partner_name'))
        ]);
        const reports = await loadTableRows('reports', () => db('reports as r')
                .select('r.report_id', 'r.page_id', 'r.category', 'r.report_title', 'r.report_year', 'r.is_published')
                .orderBy('r.report_year', 'desc').orderBy('r.report_title'));
        const reportsTableAvailable = !tableLoadErrors.reports;
        const universityProposals = await loadTableRows('university-proposals', () => db('university_project_proposal as upp')
            .join('university_projects as up', 'up.univ_project_id', 'upp.univ_project_id')
            .join('university_contact as uc', 'uc.univ_proposal_id', 'upp.univ_proposal_id')
            .join('contact as c', 'c.contact_id', 'uc.contact_id')
            .select(
                'upp.univ_proposal_id', 'upp.proposal_title', 'upp.proposal_pillar',
                'upp.proposal_description', 'upp.univ_project_proposal', 'upp.proposal_status',
                'upp.contact_consent', 'up.univ_project_title', 'c.contact_first_name',
                'c.contact_last_name', 'c.email', 'c.contact_note'
            )
            .orderBy('upp.univ_proposal_id', 'desc'));
        let donors = [];
        if (['admin', 'viewer'].includes(role)) {
            donors = await loadTableRows('donors', () => db('inquiries as i')
                .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
                .join('contact as c', 'c.contact_id', 'ic.contact_id')
                .leftJoin('inquiry_pillar as ip', 'ip.inquiry_id', 'i.inquiry_id')
                .leftJoin('pillars as p', 'p.pillar_id', 'ip.pillar_id')
                .leftJoin('inquiry_support as isup', 'isup.inquiry_id', 'i.inquiry_id')
                .leftJoin('support_type as st', 'st.support_type_id', 'isup.support_type_id')
                .whereIn('i.inquiry_type', ['donor', 'funder'])
                .select(
                    'i.inquiry_id', 'i.inquiry_type', 'i.status', 'i.country', 'i.state_province', 'i.organization',
                    'i.giving_range', 'i.inquiry_message', 'i.organization_role', 'i.contact_consent', 'i.newsletter_opt_in',
                    'p.pillar_name', 'st.support_type',
                    'c.contact_first_name', 'c.contact_last_name', 'c.email', 'c.contact_phone_number'
                )
                .orderBy('i.inquiry_id', 'desc'));
        }

        const makeRows = (resource, rows, idKey, labelOf, cellsOf) => rows.map((row) => ({
            label: labelOf(row),
            cells: cellsOf(row),
            editUrl: `/admin/manage/${resource}/${row[idKey]}/edit`,
            deleteUrl: `/admin/manage/${resource}/${row[idKey]}/delete`,
            assignmentUrl: resource === 'projects' ? `/admin/projects/${row[idKey]}/workers` : null
        }));
        const mayEdit = (resource) => canManageResource(resource, role);
        const managedTables = [
            {
                id: 'project-types', title: 'Project types', singular: 'project type',
                description: 'Create the templates that determine which metrics appear on project field reports.',
                loadError: tableLoadErrors['project-types'], headers: ['ID', 'Name', 'Description'], canManage: mayEdit('project-types'), createUrl: '/admin/project-catalog/new-type',
                rows: makeRows('project-types', projectTypes, 'project_type_id', (r) => r.project_type_name, (r) => [r.project_type_id, r.project_type_name, r.project_type_description])
            },
            {
                id: 'employees', title: 'Employees', singular: 'employee',
                description: 'Employee identities are linked to AWS Cognito. Passwords are never stored or shown here.',
                loadError: tableLoadErrors.employees, headers: ['ID', 'Name', 'Username', 'Role'], canManage: mayEdit('employees'), createUrl: '/admin/manage/employees/new',
                rows: makeRows('employees', employees, 'employee_id', (r) => `${r.emp_first_name} ${r.emp_last_name}`, (r) => [r.employee_id, `${r.emp_first_name} ${r.emp_last_name}`, r.emp_username, r.admin_role])
            },
            {
                id: 'projects', title: 'Projects', singular: 'project',
                description: 'Public project profiles and their pillar and project type.',
                loadError: tableLoadErrors.projects, headers: ['ID', 'Name', 'Pillar', 'Project type', 'Public'], canManage: mayEdit('projects'), createUrl: '/admin/project-catalog/new-project',
                rows: makeRows('projects', projects, 'project_id', (r) => r.project_name, (r) => [r.project_id, r.project_name, r.pillar_name, r.project_type_name, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'businesses', title: 'Businesses', singular: 'business',
                description: 'Public business profiles. Approved field reports provide current employees and revenue.',
                loadError: tableLoadErrors.businesses, headers: ['ID', 'Name', 'Pillar', 'Business type', 'Jobs created', 'Public'], canManage: mayEdit('businesses'), createUrl: '/admin/project-catalog/new-business',
                rows: makeRows('businesses', businesses, 'business_id', (r) => r.business_name, (r) => [r.business_id, r.business_name, r.pillar_name, r.project_type_name, r.num_jobs_created, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'partners', title: 'Partners', singular: 'partner',
                description: 'Published partner names and logos appear on the Home & About page.',
                loadError: tableLoadErrors.partners, headers: ['ID', 'Name', 'Website', 'Public'], canManage: mayEdit('partners'), createUrl: '/admin/manage/partners/new',
                rows: makeRows('partners', partners, 'partner_id', (r) => r.partner_name, (r) => [r.partner_id, r.partner_name, r.website_url, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'reports', title: 'Reports', singular: 'report',
                description: reportsTableAvailable
                    ? 'Published reports appear on the annual, financial, and governance pages. S3 object keys point to private PDFs in the configured reports bucket.'
                    : 'Apply db/migrations/20261202_reports.sql to create the reports table and enable report management.',
                loadError: tableLoadErrors.reports, headers: ['Type', 'Page', 'Year', 'Title', 'Public'], canManage: mayEdit('reports') && reportsTableAvailable, createUrl: '/admin/manage/reports/new',
                rows: makeRows('reports', reports, 'report_id', (r) => r.report_title, (r) => [REPORT_TYPES[r.category]?.title || r.category, REPORT_TYPES[r.category]?.pageName || '—', r.report_year, r.report_title, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'university-proposals', title: 'University project proposals', singular: 'proposal',
                description: 'Student submissions linked to published opportunities. Proposal status and contact permission are stored with each submission.',
                loadError: tableLoadErrors['university-proposals'], headers: ['ID', 'Opportunity', 'Applicant', 'Email', 'Proposal title', 'Pillar', 'Description', 'Admin note', 'Document key', 'Contact consent', 'Status'], canManage: mayEdit('university-proposals'), createUrl: '/admin/manage/university-proposals/new',
                statusEditable: ['admin', 'editor'].includes(role), statusColumnIndex: 10,
                rows: makeRows('university-proposals', universityProposals, 'univ_proposal_id', (r) => r.proposal_title || `Proposal ${r.univ_proposal_id}`, (r) => [r.univ_proposal_id, r.univ_project_title, `${r.contact_first_name} ${r.contact_last_name}`, r.email, r.proposal_title, r.proposal_pillar, r.proposal_description, r.contact_note, r.univ_project_proposal, r.contact_consent ? 'Yes' : 'No', ({ open: 'Open', in_review: 'In review', accepted: 'Accepted', rejected: 'Rejected' })[r.proposal_status] || r.proposal_status]).map((row, index) => ({
                    ...row,
                    statusUrl: `/admin/university-proposals/${universityProposals[index].univ_proposal_id}/status`,
                    statusValue: universityProposals[index].proposal_status,
                    statusId: universityProposals[index].univ_proposal_id
                }))
            }
        ];
        if (['admin', 'viewer'].includes(role)) {
            managedTables.push({
                id: 'donors', title: 'Donor inquiries', singular: 'donor inquiry',
                description: 'This list includes donor and funder inquiries with the key details collected by the public inquiry form.',
                loadError: tableLoadErrors.donors, headers: ['Inquiry', 'Type', 'Contact', 'Email', 'Phone', 'Organization', 'Role', 'Giving range', 'Pillar', 'Support', 'Location', 'Contact consent', 'Updates', 'Status'], canManage: mayEdit('donors'), createUrl: '/admin/manage/donors/new',
                rows: makeRows('donors', donors, 'inquiry_id', (r) => `${r.contact_first_name} ${r.contact_last_name}`, (r) => [r.inquiry_id, r.inquiry_type, `${r.contact_first_name} ${r.contact_last_name}`, r.email, r.contact_phone_number, r.organization, r.organization_role, r.giving_range, r.pillar_name, r.support_type, [r.country, r.state_province].filter(Boolean).join(', '), r.contact_consent ? 'Yes' : 'No', r.newsletter_opt_in ? 'Yes' : 'No', r.status])
            });
        }

        const code = String(req.query.notice || '');
        const errorCode = String(req.query.error || '');
        return res.render('admin.ejs', {
            managedTables,
            csrfToken: ensureAdminCsrfToken(req),
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            adminNotice: projectTypeNotice(code),
            adminError: projectTypeNotice(errorCode),
            tableLoadWarning: Object.keys(tableLoadErrors).length > 0
        });
    } catch (error) {
        console.error('Unable to load admin records:', error.message);
        return res.status(503).render('admin.ejs', {
            managedTables: [],
            csrfToken: ensureAdminCsrfToken(req),
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            adminError: 'Unable to load admin records. Confirm the approved database migrations have been applied.'
        });
    }
});

app.post('/admin/university-proposals/:id/status', requireLogin, requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    const id = req.params.id;
    const status = typeof req.body?.proposal_status === 'string' ? req.body.proposal_status : '';
    if (!validRecordId(id) || !['open', 'in_review', 'accepted', 'rejected'].includes(status)) return res.sendStatus(422);
    try {
        const updated = await db('university_project_proposal')
            .where({ univ_proposal_id: id })
            .update({ proposal_status: status });
        if (!updated) return res.redirect(303, '/admin/tables?error=proposal_status_missing#university-proposals-table');
        return res.redirect(303, '/admin/tables?notice=proposal_status_updated#university-proposals-table');
    } catch (error) {
        console.error('Unable to update university proposal status:', error.message);
        return res.status(503).send('The proposal status could not be updated. Confirm the university proposal migration has been applied.');
    }
});

const projectWorkersPath = '/admin/projects/:id/workers';
async function getProjectRoster(id) {
    if (!validRecordId(id)) return null;
    const project = await db.withSchema('public').table('projects').where('project_id', id).first();
    if (!project) return null;
    await require('./field/sites').registerSites(db);
    const work = await db.withSchema('field_app').table('work').where('project_id', id).first('id');
    return { project, work };
}

app.get(projectWorkersPath, requireLogin, async (req, res) => {
    const roster = await getProjectRoster(req.params.id);
    if (!roster) return res.sendStatus(404);
    const workers = await db('public.employees as e')
        .leftJoin('field_app.assignment as a', function joinAssignment() {
            this.on('a.subject', 'e.cognito_sub').andOnVal('a.work_id', roster.work.id);
        })
        .whereNotNull('e.cognito_sub')
        .select('e.cognito_sub as subject', 'e.field_active as active', 'e.field_access', 'a.work_id')
        .select(db.raw(`COALESCE(NULLIF(e.field_display_name, ''),
            NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name`))
        .orderBy('display_name');
    res.render('admin/project-workers.ejs', {
        project: roster.project, workers,
        canManage: canManageResource('projects', getSessionRole(req)),
        csrfToken: ensureAdminCsrfToken(req),
    });
});

app.post(projectWorkersPath, requireLogin, requireAdminCsrf, async (req, res) => {
    if (!canManageResource('projects', getSessionRole(req))) return res.sendStatus(403);
    const { subject, action } = req.body || {};
    if (typeof subject !== 'string' || !subject || subject.length > 80 ||
        !['assign', 'unassign'].includes(action)) return res.sendStatus(422);
    const roster = await getProjectRoster(req.params.id);
    if (!roster) return res.sendStatus(404);
    const assignments = () => db.withSchema('field_app').table('assignment');
    const assignment = { subject, work_id: roster.work.id };
    if (action === 'assign') {
        const worker = await db.withSchema('public').table('employees')
            .where({ cognito_sub: subject, field_active: true, field_access: true }).first('employee_id');
        if (!worker) return res.sendStatus(422);
        await assignments().insert(assignment).onConflict(['subject', 'work_id']).ignore();
    } else {
        await assignments().where(assignment).del();
    }
    res.redirect(303, `/admin/projects/${req.params.id}/workers`);
});

app.get('/admin/manage/:resource/new', requireLogin, requireResourceManager, async (req, res) => {
    const resource = req.params.resource;
    if (!getAdminResource(resource)) return res.sendStatus(404);
    try { return await renderAdminRecordForm(req, res, { resource }); }
    catch (error) {
        console.error(`Unable to prepare ${resource} form:`, error.message);
        return res.status(503).send('The required database tables are not ready.');
    }
});

app.get('/admin/manage/:resource/:id/edit', requireLogin, requireResourceManager, async (req, res) => {
    const { resource, id } = req.params;
    const config = getAdminResource(resource);
    if (!config || !validRecordId(id)) return res.sendStatus(404);
    try {
        const record = resource === 'donors'
            ? await fetchDonorInquiry(id)
            : resource === 'university-proposals'
                ? await fetchUniversityProposal(id)
            : await db(config.table).where({ [config.id]: id }).first();
        if (!record) return res.redirect(`/admin/tables?error=${resourceCode(resource, 'missing')}#${resource}-table`);
        return await renderAdminRecordForm(req, res, { resource, record });
    } catch (error) {
        console.error(`Unable to load ${resource} record:`, error.message);
        return res.status(503).send('The required database tables are not ready.');
    }
});

async function saveDonorInquiry(values, inquiryId = null) {
    return db.transaction(async (trx) => {
        const { pillarId, supportTypeId } = await ensureInquiryReferences(trx, values.pillar_code, values.support_type_code);
        let contactId;
        if (inquiryId) {
            const linked = await trx('inquiry_contact').where({ inquiry_id: inquiryId }).first('contact_id');
            if (!linked) throw new Error('Donor inquiry has no linked contact.');
            contactId = linked.contact_id;
            const otherContact = await trx('contact').whereRaw('LOWER(email) = LOWER(?)', [values.email]).whereNot('contact_id', contactId).first('contact_id');
            if (otherContact) {
                const duplicate = new Error('This email belongs to a different contact.');
                duplicate.code = 'DUPLICATE_CONTACT_EMAIL';
                throw duplicate;
            }
            await trx('contact').where({ contact_id: contactId }).update({
                email: values.email,
                contact_first_name: values.contact_first_name,
                contact_last_name: values.contact_last_name,
                contact_phone_number: values.contact_phone_number || null
            });
            await trx('inquiries').where({ inquiry_id: inquiryId }).update({
                inquiry_type: values.inquiry_type,
                inquiry_message: values.inquiry_message || null,
                status: values.status,
                organization: values.organization || null,
                organization_role: values.organization_role || null,
                country: values.country || null,
                state_province: values.state_province || null,
                giving_range: values.giving_range || null,
                contact_consent: values.contact_consent,
                newsletter_opt_in: values.newsletter_opt_in
            });
            await trx('inquiry_pillar').where({ inquiry_id: inquiryId }).delete();
            await trx('inquiry_support').where({ inquiry_id: inquiryId }).delete();
            await trx('inquiry_pillar').insert({ inquiry_id: inquiryId, pillar_id: pillarId });
            await trx('inquiry_support').insert({ inquiry_id: inquiryId, support_type_id: supportTypeId });
            await syncQualifiedInquiry(trx, inquiryId);
            return inquiryId;
        }

        let contact = await trx('contact').whereRaw('LOWER(email) = LOWER(?)', [values.email]).first('contact_id');
        if (contact) {
            contactId = contact.contact_id;
            await trx('contact').where({ contact_id: contactId }).update({
                contact_first_name: values.contact_first_name,
                contact_last_name: values.contact_last_name,
                contact_phone_number: values.contact_phone_number || null
            });
        } else {
            const [createdContact] = await trx('contact').insert({
                email: values.email,
                contact_first_name: values.contact_first_name,
                contact_last_name: values.contact_last_name,
                contact_phone_number: values.contact_phone_number || null
            }).returning('contact_id');
            contactId = createdContact.contact_id;
        }

        const [createdInquiry] = await trx('inquiries').insert({
            inquiry_type: values.inquiry_type,
            inquiry_message: values.inquiry_message || 'Added by an administrator.',
            status: values.status,
            organization: values.organization || null,
            organization_role: values.organization_role || null,
            country: values.country || null,
            state_province: values.state_province || null,
            giving_range: values.giving_range || null,
            contact_consent: values.contact_consent,
            newsletter_opt_in: values.newsletter_opt_in,
            source_page: '/admin'
        }).returning('inquiry_id');
        await trx('inquiry_contact').insert({ inquiry_id: createdInquiry.inquiry_id, contact_id: contactId });
        await trx('inquiry_pillar').insert({ inquiry_id: createdInquiry.inquiry_id, pillar_id: pillarId });
        await trx('inquiry_support').insert({ inquiry_id: createdInquiry.inquiry_id, support_type_id: supportTypeId });
        await syncQualifiedInquiry(trx, createdInquiry.inquiry_id);
        return createdInquiry.inquiry_id;
    });
}

async function saveUniversityProposal(values, proposalId = null) {
    return db.transaction(async (trx) => {
        const opportunity = await trx('university_projects')
            .where({ univ_project_id: values.univ_project_id })
            .first('univ_project_id');
        if (!opportunity) {
            const error = new Error('Choose an existing university project opportunity.');
            error.code = 'INVALID_UNIVERSITY_PROJECT';
            throw error;
        }

        if (proposalId && !await trx('university_project_proposal').where({ univ_proposal_id: proposalId }).first('univ_proposal_id')) {
            return null;
        }

        let contact = await trx('contact')
            .whereRaw('LOWER(email) = LOWER(?)', [values.email])
            .first('contact_id');
        const contactValues = {
            email: values.email,
            contact_first_name: values.contact_first_name,
            contact_last_name: values.contact_last_name,
            contact_phone_number: values.contact_phone_number || null,
            contact_note: values.contact_note || null
        };
        if (contact) {
            await trx('contact').where({ contact_id: contact.contact_id }).update(contactValues);
        } else {
            const [createdContact] = await trx('contact').insert(contactValues).returning('contact_id');
            contact = { contact_id: createdContact.contact_id };
        }

        const proposalValues = {
            univ_project_id: values.univ_project_id,
            univ_project_proposal: values.univ_project_proposal,
            proposal_title: values.proposal_title,
            proposal_pillar: values.proposal_pillar,
            proposal_description: values.proposal_description,
            proposal_status: values.proposal_status,
            contact_consent: values.contact_consent
        };
        let savedProposalId = proposalId;
        if (proposalId) {
            await trx('university_project_proposal').where({ univ_proposal_id: proposalId }).update(proposalValues);
            await trx('university_contact').where({ univ_proposal_id: proposalId }).delete();
        } else {
            const [createdProposal] = await trx('university_project_proposal').insert(proposalValues).returning('univ_proposal_id');
            savedProposalId = createdProposal.univ_proposal_id;
        }
        await trx('university_contact').insert({ univ_proposal_id: savedProposalId, contact_id: contact.contact_id });
        return savedProposalId;
    });
}

function adminFormError(error) {
    if (error?.code === 'INVALID_UNIVERSITY_PROJECT') return 'Choose an existing university project opportunity.';
    if (error?.code === '23505' || error?.code === 'DUPLICATE_CONTACT_EMAIL') return 'That name, username, Cognito ID, or email is already in use.';
    if (error?.code === 'INVALID_INQUIRY_REFERENCE') return 'Choose a valid pillar and type of support.';
    if (error?.code === '42P01' || error?.code === '42703') return 'The Aurora inquiry tables do not match this form yet. Check that the inquiry and lookup tables include the current fields.';
    return 'The record could not be saved. Check the values and database configuration, then try again.';
}

function adminDatabaseValues(resource, values) {
    if (!['projects', 'businesses'].includes(resource)) return values;
    const { latitude, longitude, ...record } = values;
    return { ...record, gps_location: latitude && longitude ? db.raw('point(?, ?)', [Number(longitude), Number(latitude)]) : null };
}

app.post('/admin/manage/:resource', requireLogin, requireResourceManager, requireAdminCsrf, async (req, res) => {
    const resource = req.params.resource;
    const config = getAdminResource(resource);
    if (!config) return res.sendStatus(404);
    const { values, errors } = parseAdminRecord(resource, req.body);
    if (Object.keys(errors).length) return renderAdminRecordForm(req, res, { resource, record: values, fieldErrors: errors, status: 400 });

    try {
        if (resource === 'reports') values.page_id = await findReportPageId(values.category);
        if (resource === 'donors') await saveDonorInquiry(values);
        else if (resource === 'university-proposals') await saveUniversityProposal(values);
        else await db(config.table).insert({ ...adminDatabaseValues(resource, values), ...(['project-types', 'projects', 'businesses', 'partners'].includes(resource) ? { updated_at: db.fn.now() } : {}) });
        const success = resourceCode(resource, 'created');
        return res.redirect(303, `/admin/tables?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
        if (resource === 'reports' && /Add a page record/.test(error.message || '')) {
            return renderAdminRecordForm(req, res, { resource, record: values, formError: error.message, status: 400 });
        }
        console.error(`Unable to add ${resource}:`, error.message);
        return renderAdminRecordForm(req, res, { resource, record: values, formError: adminFormError(error), status: error?.code === '23505' ? 409 : 500 });
    }
});

app.post('/admin/manage/:resource/:id', requireLogin, requireResourceManager, requireAdminCsrf, async (req, res) => {
    const { resource, id } = req.params;
    const config = getAdminResource(resource);
    if (!config || !validRecordId(id)) return res.sendStatus(404);
    const { values, errors } = parseAdminRecord(resource, req.body);
    if (Object.keys(errors).length) return renderAdminRecordForm(req, res, { resource, record: { ...values, [config.id]: id }, fieldErrors: errors, status: 400 });

    try {
        if (resource === 'reports') values.page_id = await findReportPageId(values.category);
        if (resource === 'donors') {
            const current = await fetchDonorInquiry(id);
            if (!current) return res.redirect(`/admin/tables?error=donor_missing#donors-table`);
            await saveDonorInquiry(values, id);
        } else if (resource === 'university-proposals') {
            const saved = await saveUniversityProposal(values, id);
            if (!saved) return res.redirect(`/admin/tables?error=${resourceCode(resource, 'missing')}#${resource}-table`);
        } else {
            const updateValues = { ...adminDatabaseValues(resource, values) };
            if (['project-types', 'projects', 'businesses', 'partners'].includes(resource)) updateValues.updated_at = db.fn.now();
            const changed = await db(config.table).where({ [config.id]: id }).update(updateValues);
            if (!changed) return res.redirect(`/admin/tables?error=${resourceCode(resource, 'missing')}#${resource}-table`);
        }
        const success = resourceCode(resource, 'updated');
        return res.redirect(303, `/admin/tables?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
        if (resource === 'reports' && /Add a page record/.test(error.message || '')) {
            return renderAdminRecordForm(req, res, { resource, record: { ...values, [config.id]: id }, formError: error.message, status: 400 });
        }
        console.error(`Unable to update ${resource}:`, error.message);
        return renderAdminRecordForm(req, res, { resource, record: { ...values, [config.id]: id }, formError: adminFormError(error), status: error?.code === '23505' ? 409 : 500 });
    }
});

async function recordIsReferenced(resource, id) {
    if (resource === 'project-types') {
        const [project, business] = await Promise.all([
            db('projects').where({ project_type_id: id }).first('project_id'),
            db('businesses').where({ project_type_id: id }).first('business_id')
        ]);
        return Boolean(project || business);
    }
    if (resource === 'projects') return Boolean(await db('field_record').where({ project_id: id }).first('field_record_id'));
    if (resource === 'businesses') return Boolean(await db('field_record').where({ business_id: id }).first('field_record_id'));
    if (resource === 'employees') {
        const references = await Promise.all([
            db('field_record').where({ recorded_by: id }).first('field_record_id'),
            db('inquiry_activity').where({ employee_id: id }).first('activity_id'),
            db('page_section').where({ edited_by: id }).first('page_id')
        ]);
        return references.some(Boolean);
    }
    if (resource === 'donors') return Boolean(await db('inquiry_activity').where({ inquiry_id: id }).first('activity_id'));
    return false;
}

app.post('/admin/manage/:resource/:id/delete', requireLogin, requireResourceManager, requireAdminCsrf, async (req, res) => {
    const { resource, id } = req.params;
    const config = getAdminResource(resource);
    if (!config || !validRecordId(id)) return res.sendStatus(404);
    if (resource === 'employees' && String(req.employee.employee_id) === id) {
        return res.redirect(`/admin/tables?error=employee_in_use#employees-table`);
    }
    try {
        if (await recordIsReferenced(resource, id)) {
            const inUseCode = resourceCode(resource, 'in_use');
            return res.redirect(303, `/admin/tables?error=${encodeURIComponent(inUseCode)}#${resource}-table`);
        }
        if (resource === 'donors') {
            await db.transaction(async (trx) => {
                await trx('inquiry_support').where({ inquiry_id: id }).delete();
                await trx('inquiry_pillar').where({ inquiry_id: id }).delete();
                await trx('inquiry_contact').where({ inquiry_id: id }).delete();
                await trx('inquiries').where({ inquiry_id: id }).whereIn('inquiry_type', ['donor', 'funder']).delete();
            });
        } else if (resource === 'university-proposals') {
            await db.transaction(async (trx) => {
                await trx('university_contact').where({ univ_proposal_id: id }).delete();
                await trx('university_project_proposal').where({ univ_proposal_id: id }).delete();
            });
        } else {
            await db(config.table).where({ [config.id]: id }).delete();
        }
        const success = resourceCode(resource, 'deleted');
        return res.redirect(303, `/admin/tables?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
        console.error(`Unable to delete ${resource}:`, error.message);
        const inUseCode = resourceCode(resource, 'in_use');
        return res.redirect(303, `/admin/tables?error=${encodeURIComponent(error.code === '23503' ? inUseCode : 'record_delete_failed')}#${resource}-table`);
    }
});

// Privacy policy is public and linked from the shared site footer.
app.get('/privacy-policy', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    return res.render('privacy-policy.ejs');
});
// Public inquiry page; visitors need to reach it without a staff login.
app.get('/get_involved', async (req, res) => {
    const pageData = db
        ? await getGetInvolvedRenderData(db)
        : { content: {}, universityProjects: [], universityProjectPillars: Object.values(PILLAR_OPTIONS) };
    return res.render('get_involved.ejs', pageData);
});

function validateUniversityProposalFile(file) {
    if (!file?.buffer?.length) return null;
    const originalName = path.basename(String(file.originalname || '').replace(/\\/g, '/'));
    const extension = path.extname(originalName).toLowerCase();
    const allowedTypes = {
        '.pdf': { contentType: 'application/pdf', signature: file.buffer.subarray(0, 5).toString() === '%PDF-' },
        '.docx': { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', signature: file.buffer.subarray(0, 2).toString('ascii') === 'PK' },
        '.doc': { contentType: 'application/msword', signature: file.buffer.subarray(0, 8).equals(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])) }
    };
    const fileType = allowedTypes[extension];
    if (!fileType || !fileType.signature) return null;

    const safeName = originalName.normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(-120) || `proposal${extension}`;
    return { contentType: fileType.contentType, safeName };
}

// Validate the proposal and attachment before creating the database record and storing the document.
app.post('/api/university-proposals', parseUniversityProposalUpload, async (req, res) => {
    if (!db) return res.status(503).json({ error: 'Proposal submissions are not available right now.' });

    const projectId = typeof req.body?.univ_project_id === 'string' ? req.body.univ_project_id.trim() : '';
    const firstName = typeof req.body?.contact_first_name === 'string' ? req.body.contact_first_name.trim() : '';
    const lastName = typeof req.body?.contact_last_name === 'string' ? req.body.contact_last_name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phone = typeof req.body?.contact_phone_number === 'string' ? req.body.contact_phone_number.trim() : '';
    const proposalTitle = typeof req.body?.proposal_title === 'string' ? req.body.proposal_title.trim() : '';
    const proposalPillar = typeof req.body?.proposal_pillar === 'string' ? req.body.proposal_pillar.trim() : '';
    const proposalDescription = typeof req.body?.proposal_description === 'string' ? req.body.proposal_description.trim() : '';
    const contactConsent = req.body?.contact_consent === 'yes';
    const file = req.file;

    if (!validRecordId(projectId)) return res.status(400).json({ error: 'Choose an open university project before submitting.' });
    if (!firstName || firstName.length > 150) return res.status(400).json({ error: 'Enter a first name (150 characters or fewer).' });
    if (!lastName || lastName.length > 150) return res.status(400).json({ error: 'Enter a last name (150 characters or fewer).' });
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (!proposalTitle || proposalTitle.length > 200) return res.status(400).json({ error: 'Enter a project proposal title (200 characters or fewer).' });
    if (!Object.values(PILLAR_OPTIONS).includes(proposalPillar)) return res.status(400).json({ error: 'Choose one of SR&C’s three pillars.' });
    if (!proposalDescription || proposalDescription.length > 5000) return res.status(400).json({ error: 'Enter a project description (5,000 characters or fewer).' });
    if (phone.length > 80) return res.status(400).json({ error: 'Phone must be 80 characters or fewer.' });
    if (!contactConsent) return res.status(400).json({ error: 'Permission for SR&C to contact you about this proposal is required.' });
    const validFile = validateUniversityProposalFile(file);
    if (!validFile) return res.status(400).json({ error: 'Upload a PDF, DOC, or DOCX proposal document.' });

    let project;
    try {
        project = await db('university_projects')
            .where({ univ_project_id: projectId, univ_is_published: true })
            .first('univ_project_id');
    } catch (error) {
        console.error('Unable to verify university project proposal target:', error.code || error.name);
        return res.status(503).json({ error: 'University project opportunities are temporarily unavailable.' });
    }
    if (!project) return res.status(400).json({ error: 'That opportunity is no longer open for proposals.' });

    const bucket = process.env.UNIVERSITY_PROPOSALS_S3_BUCKET || 'proposals-solomon-842422316576-ap-southeast-2-an';
    const key = `university-proposals/${projectId}/${crypto.randomUUID()}-${validFile.safeName}`;
    const { PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

    try {
        await getUniversityProposalsS3Client().send(new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: file.buffer,
            ContentType: validFile.contentType,
            ContentDisposition: `attachment; filename="${validFile.safeName}"`,
            CacheControl: 'private, no-store'
        }), { abortSignal: AbortSignal.timeout(30_000) });
    } catch (error) {
        console.error('Unable to upload university proposal document:', error.name || error.code);
        return res.status(503).json({ error: 'The proposal document could not be uploaded. Please try again.' });
    }

    try {
        const proposalId = await db.transaction(async (trx) => {
            await enforceWeeklySubmissionLimit(trx, email, 'university_proposal');

            let contact = await trx('contact')
                .whereRaw('LOWER(email) = LOWER(?)', [email])
                .first('contact_id');

            if (!contact) {
                let [insertedContact] = await trx('contact')
                    .insert({
                        email,
                        contact_first_name: firstName,
                        contact_last_name: lastName,
                        contact_note: null,
                        contact_phone_number: phone || null
                    })
                    .onConflict('email')
                    .ignore()
                    .returning('contact_id');
                contact = insertedContact || await trx('contact')
                    .whereRaw('LOWER(email) = LOWER(?)', [email])
                    .first('contact_id');
            } else {
                const update = {
                    contact_first_name: firstName,
                    contact_last_name: lastName
                };
                if (phone) update.contact_phone_number = phone;
                await trx('contact').where({ contact_id: contact.contact_id }).update(update);
            }

            if (!contact) throw new Error('Contact row was not created or found.');

            const [proposal] = await trx('university_project_proposal')
                .insert({
                    univ_project_id: projectId,
                    univ_project_proposal: key,
                    proposal_title: proposalTitle,
                    proposal_pillar: proposalPillar,
                    proposal_description: proposalDescription,
                    proposal_status: 'open',
                    contact_consent: true
                })
                .returning('univ_proposal_id');

            await trx('university_contact').insert({
                univ_proposal_id: proposal.univ_proposal_id,
                contact_id: contact.contact_id
            });

            return String(proposal.univ_proposal_id);
        });

        return res.status(201).json({
            ok: true,
            message: 'Your proposal was submitted successfully.',
            proposalId
        });
    } catch (error) {
        if (!(error instanceof SubmissionRateLimitError)) {
            console.error('Unable to save university proposal:', {
                code: error.code || error.name,
                table: error.table,
                column: error.column,
                constraint: error.constraint,
                message: error.message
            });
        }
        try {
            await getUniversityProposalsS3Client().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        } catch (cleanupError) {
            console.error('Unable to remove unlinked university proposal object:', cleanupError.name || cleanupError.code);
        }
        if (error instanceof SubmissionRateLimitError) {
            return res.status(429).json({ error: error.message });
        }
        return res.status(500).json({ error: 'The proposal could not be saved. Please try again.' });
    }
});

// Save a public inquiry across the schema's contact, inquiries, and junction tables.
// Enable transactional receipts only when a deployer has configured an SES sender.
const inquiryEmailFrom = process.env.INQUIRY_EMAIL_FROM?.trim();
const inquiryEmail = inquiryEmailFrom ? require('./db/inquiry-email') : null;

// Save the inquiry and its optional confirmation job together, then acknowledge the original submission.
app.post('/api/inquiries', async (req, res) => {
    if (!db) {
        return res.status(503).json({ error: 'Inquiry submissions are not available yet.' });
    }

    try {
        const result = await createInquiry(db, req.body, inquiryEmail?.enqueueInquiryEmail);
        return res.status(201).json({
            ok: true,
            message: 'Thank you. Your inquiry has been received.',
            inquiryId: result.inquiryId
        });
    } catch (error) {
        if (error instanceof InquiryValidationError) {
            return res.status(400).json({ error: error.message, fields: error.fields });
        }
        if (error instanceof SubmissionRateLimitError) {
            return res.status(429).json({ error: error.message });
        }
        if (error instanceof InquiryReferenceDataError) {
            return res.status(503).json({ error: 'Inquiry options are not configured yet.' });
        }

        console.error('Unable to save inquiry:', {
            code: error.code || error.name,
            table: error.table,
            column: error.column,
            constraint: error.constraint,
            message: error.message
        });
        if (error.code === '42P01' || error.code === '42703') {
            return res.status(503).json({ error: 'Inquiry storage is not configured for the current form. Please contact the site administrator.' });
        }
        return res.status(500).json({ error: 'Unable to save your inquiry right now.' });
    }
});

// Public impact page; published businesses and approved field activity are database-driven.
app.get('/our_impact', async (req, res) => {
    const impactCalendarYear = getSolomonCalendarYear();
    if (!db) return res.render('our_impact.ejs', { impactCalendarYear, impactSnapshot: null });
    const [content, impactData] = await Promise.all([
        getImpactPageContent(db).catch(error => {
            console.error('Unable to load impact page CMS content:', error.message);
            return {};
        }),
        getImpactContent(db).catch(error => {
            console.error('Unable to load impact page content:', error.message);
            return { approvedProjects: [], approvedBusinesses: [], impactSnapshot: null };
        })
    ]);
    return res.render('our_impact.ejs', { content, impactCalendarYear, ...impactData });
});

// Public report indexes. The database controls which reports are public;
// private S3 object keys are only used by the server-side PDF route below.
app.get('/reports/:type', async (req, res) => {
    const type = req.params.type;
    if (!Object.hasOwn(REPORT_TYPES, type)) return res.sendStatus(404);
    const typeConfig = REPORT_TYPES[type];

    let reports = [];
    let reportsAvailable = Boolean(db);
    if (db) {
        try {
            reports = await db('reports')
                .where({ 'reports.category': type, 'reports.is_published': true })
                .select('reports.report_id', 'reports.category as report_type', 'reports.report_title as title', 'reports.report_year')
                .orderBy('reports.report_year', 'desc')
                .orderBy('reports.report_title');
        } catch (error) {
            reportsAvailable = false;
            console.error(`Unable to load ${type} reports:`, error.message);
        }
    }
    const reportsByYear = reports.reduce((groups, report) => {
        const existingGroup = groups.find((group) => group.year === report.report_year);
        if (existingGroup) existingGroup.reports.push(report);
        else groups.push({ year: report.report_year, reports: [report] });
        return groups;
    }, []);

    return res.render('reports/index.ejs', {
        type,
        typeConfig,
        reports,
        reportsByYear,
        reportsAvailable
    });
});

app.get('/reports/:type/:id', async (req, res) => {
    const { type, id } = req.params;
    if (!Object.hasOwn(REPORT_TYPES, type)) return res.sendStatus(404);
    const typeConfig = REPORT_TYPES[type];
    if (!validRecordId(id) || !db) return res.sendStatus(404);
    try {
        const report = await db('reports')
            .where({ 'reports.report_id': id, 'reports.category': type, 'reports.is_published': true })
            .select('reports.report_id', 'reports.category as report_type', 'reports.report_title as title', 'reports.report_year')
            .first();
        if (!report) return res.sendStatus(404);
        return res.render('reports/view.ejs', {
            report,
            typeConfig,
            fileUrl: `/reports-file/${report.report_id}`
        });
    } catch (error) {
        console.error('Unable to load public report:', error.message);
        return res.status(503).send('Reports are temporarily unavailable.');
    }
});

// Stream only an approved public row's object. The browser never gets arbitrary
// bucket access, AWS credentials, or an unsigned public S3 URL.
// Stream the published report file by ID after checking its publication state.
app.get('/reports-file/:id', async (req, res) => {
    const { id } = req.params;
    if (!validRecordId(id) || !db) return res.sendStatus(404);
    try {
        const report = await db('reports')
            .where({ 'reports.report_id': id, 'reports.is_published': true })
            .select('reports.report_id', 'reports.report_title as title', 'reports.report as s3_key')
            .first();
        if (!report) return res.sendStatus(404);
        if (!process.env.REPORTS_S3_BUCKET) return res.status(503).send('The reports storage bucket is not configured yet.');
        if (!report.s3_key || report.s3_key.startsWith('/') || report.s3_key.split('/').includes('..') || report.s3_key.includes('://') || report.s3_key.includes('\\')) {
            return res.status(503).send('This report has no valid storage object configured.');
        }

        const { GetObjectCommand } = require('@aws-sdk/client-s3');
        const object = await getReportsS3Client().send(new GetObjectCommand({
            Bucket: process.env.REPORTS_S3_BUCKET,
            Key: report.s3_key
        }));
        if (!object.Body) return res.status(404).send('The report file was not found.');
        const fallbackName = `srca-report-${report.report_id}.pdf`;
        const safeTitle = String(report.title || fallbackName).replace(/[^a-z0-9 _.-]/gi, '').trim() || fallbackName;
        const filename = /\.pdf$/i.test(safeTitle) ? safeTitle : `${safeTitle}.pdf`;
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="${filename}"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=300',
            'Content-Security-Policy': "frame-ancestors 'self'"
        });
        if (object.ContentLength) res.set('Content-Length', String(object.ContentLength));
        await pipeline(object.Body, res);
    } catch (error) {
        if (res.headersSent) {
            res.destroy(error);
            return;
        }
        if (error?.name === 'NoSuchKey' || error?.name === 'NotFound') return res.status(404).send('The report file was not found.');
        if (error?.code === 'MODULE_NOT_FOUND') return res.status(503).send('S3 report support is not installed yet.');
        console.error('Unable to retrieve public report from S3:', error.name || 'S3 error');
        return res.status(503).send('The report file is temporarily unavailable.');
    }
});

// route for businesses.ejs (to DISPLAY the page) BUSINESSES ROUTE if need
//app.get('/businesses', requireLogin, (req, res) => {
    //res.render('businesses.ejs');
//});

app.get('/admin/pages', requireLogin, requireAdminRoles('admin', 'editor'), async (req, res) => {
    const role = getSessionRole(req);

    try {
        const pages = await db('pages as p')
            .leftJoin(
                'page_revision as pr',
                'p.published_revision_id',
                'pr.revision_id'
            )
            .whereRaw("LOWER(TRIM(p.page_name)) <> 'admin/tables'")
            .whereNotIn('p.page_name', Object.values(REPORT_TYPES).map(({ pageName }) => pageName))
            .select(
                'p.page_id',
                'p.page_name',
                'p.published_revision_id',
                'pr.version_num as published_version'
            )
            .orderBy('p.page_id');

        let approvedGallery = [];
        let galleryLoadError = false;
        try {
            approvedGallery = await db('field_content as fc')
                .leftJoin('photo_library as pl', 'pl.photo_id', 'fc.photo_id')
                .leftJoin('content_consent as cc', 'cc.content_id', 'fc.content_id')
                .leftJoin('field_content_review as review', 'review.content_id', 'fc.content_id')
                .whereRaw("COALESCE(review.approval_status, fc.approval_status) = 'approved'")
                .select('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key')
                .count({ consent_count: 'cc.consent_id' }).count({ withdrawn_count: 'cc.withdrawn_at' })
                .groupBy('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key',
                    'review.approval_status', 'fc.approval_status')
                .havingRaw('count(cc.consent_id) > 0 AND count(cc.withdrawn_at) = 0')
                .orderBy('fc.content_id', 'desc');
        } catch (galleryError) {
            galleryLoadError = true;
            console.error('Unable to load approved content gallery:', galleryError.message);
        }

        return res.render('admin-pages.ejs', {
            pages,
            approvedGallery,
            galleryLoadError,
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            canEditPages: ['admin', 'editor'].includes(role),
            csrfToken: ensureAdminCsrfToken(req),
            adminError: null
        });

    } catch (error) {
        console.error('Unable to load CMS pages:', error.message);

        return res.status(503).render('admin-pages.ejs', {
            pages: [],
            approvedGallery: [],
            galleryLoadError: false,
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            canEditPages: ['admin', 'editor'].includes(role),
            csrfToken: ensureAdminCsrfToken(req),
            adminError: 'Unable to load website pages.'
        });
    }
});


// Load the CMS page revision, editable fields, and available images for the page editor.
app.get('/admin/pages/:pageName', requireLogin, requireAdminRoles('admin', 'editor'), async (req, res) => {
    const role = getSessionRole(req);
    const pageName = req.params.pageName;

    try {
        // First, retrieve the selected website page.
        const page = await db('pages')
            .where('page_name', pageName)
            .first();

        if (!page) {
            return res.status(404).send('Page not found.');
        }

        // Editors continue from their latest draft. Viewers only see published content.
        const editable = ['admin', 'editor'].includes(role);
        const publishedRevision = page.published_revision_id
            ? await db('page_revision')
                .where({ page_id: page.page_id, revision_id: page.published_revision_id })
                .first('version_num')
            : null;
        const draftRevision = editable
            ? await db('page_revision')
                .where({ page_id: page.page_id, status: 'draft' })
                .modify(query => {
                    if (publishedRevision) query.where('version_num', '>', publishedRevision.version_num);
                })
                .orderBy('version_num', 'desc')
                .first('revision_id', 'version_num', 'created_at', 'edited_by')
            : null;
        const sourceRevisionId = draftRevision?.revision_id || page.published_revision_id;

        let fields = [];

        if (sourceRevisionId) {
            fields = await db('page_content')
                .where('revision_id', sourceRevisionId)
                .select(
                    'content_id',
                    'field_key',
                    'content_type',
                    'content_value',
                    'photo_id'
                )
                .orderBy('field_key');
        }

        // Offer the Get Involved hero as an image CMS field even before its
        // first revision has been saved. The selected photo will be written
        // into the next normal page revision when an editor saves a draft.
        if (pageName === 'get_involved' && !fields.some(field =>
            field.field_key === GET_INVOLVED_HERO_FIELD_KEY
        )) {
            fields.push({
                content_id: 'get-involved-hero-image',
                field_key: GET_INVOLVED_HERO_FIELD_KEY,
                content_type: 'image',
                content_value: '',
                photo_id: await findPhotoIdForS3Key(db, GET_INVOLVED_HERO_S3_KEY)
            });
        }
        if (pageName === 'get_involved') {
            for (const imageField of GET_INVOLVED_CARD_IMAGE_FIELDS) {
                const existingField = fields.find(field => field.field_key === imageField.field_key);
                if (existingField) {
                    existingField.label = imageField.label;
                    continue;
                }
                fields.push({
                    content_id: imageField.content_id,
                    field_key: imageField.field_key,
                    label: imageField.label,
                    content_type: 'image',
                    content_value: '',
                    photo_id: await findPhotoIdForS3Key(db, imageField.s3_key)
                });
            }
            fields = addGetInvolvedTextDefaults(fields);
        }

        // Keep the shared site logo editable from the Home & About CMS page.
        if (pageName === 'home' && !fields.some(field =>
            field.field_key === HOME_LOGO_FIELD_KEY
        )) {
            fields.push({
                content_id: 'home-site-logo-image',
                field_key: HOME_LOGO_FIELD_KEY,
                content_type: 'image',
                content_value: '',
                photo_id: await findPhotoIdForS3Key(db, HOME_LOGO_S3_KEY) ||
                    HEADER_LOGO_FALLBACK_PHOTO_ID
            });
        }
        if (pageName === 'our_impact') {
            fields = addImpactPageDefaults(fields, process.env.IMPACT_HERO_PHOTO_ID || null);
        }

        for (const field of fields) {
            if (field.content_type === 'image' && field.photo_id) {
                try {
                    const storedPhoto = await db('photo_library')
                        .where({ photo_id: field.photo_id })
                        .first('alt_text');
                    field.altText = storedPhoto?.alt_text || '';
                    field.previewUrl = await getPhotoUrl(db, field.photo_id, {
                        ...(field.field_key === HOME_LOGO_FIELD_KEY
                            ? { allowSvg: true, bucket: HOME_LOGO_S3_BUCKET }
                            : {}),
                        ...(pageName === 'get_involved'
                            ? { bucket: GET_INVOLVED_HERO_S3_BUCKET }
                            : {})
                    });
                } catch (error) {
                    console.error(`Unable to preview CMS image ${field.field_key}:`, error.message);
                }
            }
        }

        // Load gallery independently so S3 errors do not
        // prevent the page editor from loading.
        let gallery = [];
        let galleryError = null;

        try {
            gallery = await getPhotoGallery(
                db,
                pageName === 'get_involved'
                    ? { bucket: GET_INVOLVED_HERO_S3_BUCKET }
                    : pageName === 'home'
                        ? { bucket: HOME_LOGO_S3_BUCKET }
                    : {}
            );
        } catch (error) {
            console.error('Unable to load photo gallery:', error.message);
            galleryError = 'The photo library is temporarily unavailable.';
        }

        if (pageName === 'get_involved') {
            for (const field of fields.filter(item => item.content_type === 'image' && item.photo_id)) {
                if (gallery.some(photo => String(photo.photoId) === String(field.photo_id))) continue;
                const storedPhoto = await db('photo_library')
                    .where({ photo_id: field.photo_id })
                    .first('s3_file_key', 'alt_text');
                gallery.push({
                    photoId: field.photo_id,
                    fileName: storedPhoto?.s3_file_key?.split('/').pop() || field.label || 'Current page image',
                    fileType: photoFileType(storedPhoto?.s3_file_key),
                    folderPath: s3FolderPath(storedPhoto?.s3_file_key),
                    altText: storedPhoto?.alt_text || '',
                    previewUrl: field.previewUrl || null,
                    selectable: isSelectablePhotoKey(storedPhoto?.s3_file_key)
                });
            }
        }

        const logoField = fields.find(field =>
            field.field_key === HOME_LOGO_FIELD_KEY
        );
        if (logoField?.photo_id && !gallery.some(photo =>
            String(photo.photoId) === String(logoField.photo_id)
        )) {
            const storedLogo = await db('photo_library')
                .where({ photo_id: logoField.photo_id })
                .first('s3_file_key', 'alt_text');
            gallery.push({
                photoId: logoField.photo_id,
                fileName: storedLogo?.s3_file_key?.split('/').pop() || 'Current site logo',
                fileType: photoFileType(storedLogo?.s3_file_key),
                folderPath: s3FolderPath(storedLogo?.s3_file_key),
                altText: storedLogo?.alt_text || '',
                previewUrl: logoField.previewUrl || null,
                selectable: isSelectablePhotoKey(storedLogo?.s3_file_key)
            });
        }

        return res.render('admin-page-edit.ejs', {
            page,
            draftRevision,
            sourceRevisionId,
            sourceVersion: draftRevision?.version_num || null,
            fields,
            gallery,
            galleryError,
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            canEditPages: ['admin', 'editor'].includes(role),
            csrfToken: ensureAdminCsrfToken(req),
            notice: req.query.notice === 'draft-saved'
                ? 'Draft saved.'
                : req.query.notice === 'published'
                    ? 'Draft published.'
                    : ''
        });

    } catch (error) {
        console.error('Unable to load page editor:', error.message);
        return res.status(503).send('Unable to load page editor.');
    }
});


app.get(
    '/admin/pages/:pageName/preview',
    requireLogin,
    async (req, res) => {
        const { pageName } = req.params;
        if (!['our_impact', 'get_involved'].includes(pageName)) return res.sendStatus(404);
        const canEdit = ['admin', 'editor'].includes(getSessionRole(req));
        if (!canEdit) return res.sendStatus(403);
        const editorMode = req.query.mode === 'edit';

        try {
            const page = await db('pages')
                .where('page_name', pageName)
                .first('page_id', 'published_revision_id');
            if (!page) return res.sendStatus(404);

            const activeDraft = await db('page_revision')
                .where({ page_id: page.page_id, status: 'draft' })
                .orderBy('version_num', 'desc')
                .first('revision_id');
            if (activeDraft) {
                return res.redirect(303,
                    `/admin/pages/${encodeURIComponent(pageName)}/preview/${encodeURIComponent(activeDraft.revision_id)}${editorMode ? '?mode=edit' : ''}`);
            }
            if (page.published_revision_id) {
                return res.redirect(303,
                    `/admin/pages/${encodeURIComponent(pageName)}/preview/${encodeURIComponent(page.published_revision_id)}${editorMode ? '?mode=edit' : ''}`);
            }

            res.set('Cache-Control', 'no-store');
            if (pageName === 'our_impact') {
                const [content, impactData] = await Promise.all([
                    getImpactPageContent(db),
                    getImpactContent(db).catch(error => {
                        console.error('Unable to load impact data for initial CMS preview:', error.message);
                        return { approvedProjects: [], approvedBusinesses: [], impactSnapshot: null };
                    })
                ]);
                return res.render('our_impact.ejs', {
                    content,
                    impactCalendarYear: getSolomonCalendarYear(),
                    ...impactData,
                    isInitialPreview: true,
                    isCmsEditorFrame: editorMode,
                    cmsEditableKeys: Object.keys(content),
                    previewPageName: pageName
                });
            }

            const pageData = await getGetInvolvedRenderData(db);
            return res.render('get_involved.ejs', {
                ...pageData,
                isInitialPreview: true,
                isCmsEditorFrame: editorMode,
                cmsEditableKeys: Object.keys(pageData.content || {}),
                previewPageName: pageName
            });
        } catch (error) {
            console.error(`Unable to render initial ${pageName} page preview:`, error.message);
            return res.status(503).send('Unable to preview this page.');
        }
    }
);

app.get(
    '/admin/pages/:pageName/preview/:revisionId',
    requireLogin,
    async (req, res) => {
        const { pageName, revisionId } = req.params;
        if (!validRecordId(revisionId) || !['home', 'our_impact', 'get_involved'].includes(pageName)) return res.sendStatus(404);
        const canEdit = ['admin', 'editor'].includes(getSessionRole(req));
        const editorMode = req.query.mode === 'edit';
        if (editorMode && !canEdit) return res.sendStatus(403);

        try {
            const revision = await db('pages as p')
                .join('page_revision as pr', 'p.page_id', 'pr.page_id')
                .where('p.page_name', pageName)
                .where('pr.revision_id', revisionId)
                .select('p.page_id', 'p.published_revision_id', 'pr.revision_id', 'pr.version_num', 'pr.status', 'pr.created_at')
                .first();
            if (!revision) return res.sendStatus(404);

            if (revision.status === 'draft') {
                const publishedRevision = revision.published_revision_id
                    ? await db('page_revision')
                        .where({ page_id: revision.page_id, revision_id: revision.published_revision_id })
                        .first('version_num')
                    : null;
                const activeDraft = await db('page_revision')
                    .where({ page_id: revision.page_id, status: 'draft' })
                    .modify(query => {
                        if (publishedRevision) query.where('version_num', '>', publishedRevision.version_num);
                    })
                    .orderBy('version_num', 'desc')
                    .first('revision_id');
                if (!canEdit || String(activeDraft?.revision_id) !== String(revision.revision_id)) {
                    return res.sendStatus(404);
                }
            } else if (
                revision.status !== 'published' ||
                String(revision.published_revision_id) !== String(revision.revision_id)
            ) {
                return res.sendStatus(404);
            }

            res.set('Cache-Control', 'no-store');
            if (pageName === 'home') {
                const content = await getHomeContent(db, { revisionId: revision.revision_id });
                return res.render('index.ejs', {
                    ...content,
                    isDraftPreview: revision.status === 'draft',
                    isCmsEditorFrame: editorMode && canEdit,
                    cmsEditableKeys: Object.keys(content.content || {}),
                    previewRevision: revision,
                    previewPageName: pageName
                });
            }

            if (pageName === 'our_impact') {
                const [content, impactData] = await Promise.all([
                    getImpactPageContent(db, { revisionId: revision.revision_id }),
                    getImpactContent(db).catch(error => {
                        console.error('Unable to load impact data for CMS preview:', error.message);
                        return { approvedProjects: [], approvedBusinesses: [], impactSnapshot: null };
                    })
                ]);
                return res.render('our_impact.ejs', {
                    content,
                    impactCalendarYear: getSolomonCalendarYear(),
                    ...impactData,
                    isDraftPreview: revision.status === 'draft',
                    isCmsEditorFrame: editorMode && canEdit,
                    cmsEditableKeys: Object.keys(content),
                    previewRevision: revision,
                    previewPageName: pageName
                });
            }

            const pageData = await getGetInvolvedRenderData(db, revision.revision_id);
            return res.render('get_involved.ejs', {
                ...pageData,
                isDraftPreview: revision.status === 'draft',
                isCmsEditorFrame: editorMode && canEdit,
                cmsEditableKeys: Object.keys(pageData.content || {}),
                previewRevision: revision,
                previewPageName: pageName
            });
        } catch (error) {
            console.error('Unable to preview CMS draft:', error.message);
            return res.status(503).send('Unable to preview this draft.');
        }
    }
);


app.post(
    '/admin/pages/:pageName/publish/:revisionId',
    requireLogin,
    requirePageEditor,
    requireAdminCsrf,
    async (req, res) => {
        const { pageName, revisionId } = req.params;
        if (!validRecordId(revisionId)) return res.sendStatus(404);

        try {
            await db.transaction(async trx => {
                const page = await trx('pages')
                    .where('page_name', pageName)
                    .forUpdate()
                    .first();
                if (!page) {
                    const error = new Error('Page not found.');
                    error.status = 404;
                    throw error;
                }

                // Lock the requested draft so its status stays stable while the page is published.
                const draft = await trx('page_revision')
                    .where({ page_id: page.page_id, revision_id: revisionId, status: 'draft' })
                    .forUpdate()
                    .first('revision_id', 'version_num');
                if (!draft) {
                    const error = new Error('That draft is no longer available to publish.');
                    error.status = 409;
                    throw error;
                }

                const publishedRevision = page.published_revision_id
                    ? await trx('page_revision')
                        .where({ page_id: page.page_id, revision_id: page.published_revision_id })
                        .first('version_num')
                    : null;
                const latestDraft = await trx('page_revision')
                    .where({ page_id: page.page_id, status: 'draft' })
                    .modify(query => {
                        if (publishedRevision) query.where('version_num', '>', publishedRevision.version_num);
                    })
                    .orderBy('version_num', 'desc')
                    .first('revision_id');
                // Reject stale publish requests that would replace the live page with an older draft.
                if (String(latestDraft?.revision_id) !== String(draft.revision_id)) {
                    const error = new Error('A newer draft exists. Open the page editor and publish the latest draft.');
                    error.status = 409;
                    throw error;
                }

                if (page.published_revision_id) {
                    await trx('page_revision')
                        .where({
                            page_id: page.page_id,
                            revision_id: page.published_revision_id,
                            status: 'published'
                        })
                        .update({ status: 'archived' });
                }

                await trx('page_revision')
                    .where({ page_id: page.page_id, revision_id: draft.revision_id })
                    .update({ status: 'published', published_at: trx.fn.now() });

                await trx('pages')
                    .where({ page_id: page.page_id })
                    .update({ published_revision_id: draft.revision_id });
            });

            return res.redirect(303, `/admin/pages/${encodeURIComponent(pageName)}?notice=published`);
        } catch (error) {
            console.error('Unable to publish CMS draft:', error.message);
            const status = error.status || 500;
            return res.status(status).send(status === 500
                ? 'Unable to publish draft. Please try again.'
                : error.message);
        }
    }
);



app.post(
    '/admin/pages/:pageName/draft',
    requireLogin,
    requirePageEditor,
    requireAdminCsrf,
    async (req, res) => {
        const pageName = req.params.pageName;

        try {
            const result = await db.transaction(async (trx) => {
                const unexpectedBodyKeys = Object.keys(req.body || {}).filter(
                    key => !['_csrf', 'fields', 'photos'].includes(key)
                );
                if (unexpectedBodyKeys.length) {
                    const error = new Error('Unexpected form fields.');
                    error.status = 400;
                    throw error;
                }

                // Lock the page to serialize revision creation.
                const page = await trx('pages')
                    .where('page_name', pageName)
                    .forUpdate()
                    .first();

                if (!page) {
                    const error = new Error('Page not found.');
                    error.status = 404;
                    throw error;
                }

                const publishedRevision = page.published_revision_id
                    ? await trx('page_revision')
                        .where({ page_id: page.page_id, revision_id: page.published_revision_id })
                        .first('version_num')
                    : null;
                const latestDraft = await trx('page_revision')
                    .where({ page_id: page.page_id, status: 'draft' })
                    .modify(query => {
                        if (publishedRevision) query.where('version_num', '>', publishedRevision.version_num);
                    })
                    .orderBy('version_num', 'desc')
                    .first('revision_id', 'version_num');
                const sourceRevisionId = latestDraft?.revision_id || page.published_revision_id;

                if (!sourceRevisionId && !['our_impact', 'get_involved'].includes(pageName)) {
                    const error = new Error(
                        'This page has no published content to edit.'
                    );
                    error.status = 400;
                    throw error;
                }

                // Retrieve the authoritative latest draft, or the published version
                // when no draft exists. Never trust a revision ID from the browser.
                const publishedFields = sourceRevisionId
                    ? await trx('page_content')
                        .where('revision_id', sourceRevisionId)
                        .select(
                            'field_key',
                            'content_type',
                            'content_value',
                            'photo_id'
                        )
                    : [];

                const editableFields = [...publishedFields];
                if (pageName === 'get_involved' && !editableFields.some(field =>
                    field.field_key === GET_INVOLVED_HERO_FIELD_KEY
                )) {
                    editableFields.push({
                        field_key: GET_INVOLVED_HERO_FIELD_KEY,
                        content_type: 'image',
                        content_value: '',
                        photo_id: await findPhotoIdForS3Key(trx, GET_INVOLVED_HERO_S3_KEY)
                    });
                }
                if (pageName === 'get_involved') {
                    for (const imageField of GET_INVOLVED_CARD_IMAGE_FIELDS) {
                        if (editableFields.some(field => field.field_key === imageField.field_key)) continue;
                        editableFields.push({
                            field_key: imageField.field_key,
                            content_type: 'image',
                            content_value: '',
                            photo_id: await findPhotoIdForS3Key(trx, imageField.s3_key)
                        });
                    }
                    editableFields.splice(
                        0,
                        editableFields.length,
                        ...addGetInvolvedTextDefaults(editableFields)
                    );
                }
                if (pageName === 'home' && !editableFields.some(field =>
                    field.field_key === HOME_LOGO_FIELD_KEY
                )) {
                    editableFields.push({
                        field_key: HOME_LOGO_FIELD_KEY,
                        content_type: 'image',
                        content_value: '',
                        photo_id: await findPhotoIdForS3Key(trx, HOME_LOGO_S3_KEY) ||
                            HEADER_LOGO_FALLBACK_PHOTO_ID
                    });
                }
                if (pageName === 'our_impact') {
                    const impactFields = addImpactPageDefaults(
                        editableFields,
                        process.env.IMPACT_HERO_PHOTO_ID || null
                    );
                    editableFields.splice(0, editableFields.length, ...impactFields);
                }

                const submitted = req.body?.fields;
                const submittedPhotos = req.body?.photos ?? {};

                if (
                    !submitted ||
                    typeof submitted !== 'object' ||
                    Array.isArray(submitted) ||
                    Object.getPrototypeOf(submitted) !== Object.prototype
                ) {
                    const error = new Error('Invalid form submission.');
                    error.status = 400;
                    throw error;
                }

                if (
                    !submittedPhotos ||
                    typeof submittedPhotos !== 'object' ||
                    Array.isArray(submittedPhotos) ||
                    Object.getPrototypeOf(submittedPhotos) !== Object.prototype
                ) {
                    const error = new Error('Invalid photo selection.');
                    error.status = 400;
                    throw error;
                }

                const expectedKeys = editableFields.map(
                    field => field.field_key
                );

                // Reject unexpected fields.
                const unexpectedKeys = Object.keys(submitted).filter(
                    key => !expectedKeys.includes(key)
                );

                if (unexpectedKeys.length) {
                    const error = new Error('Unexpected content fields.');
                    error.status = 400;
                    throw error;
                }

                const imageFields = new Map(editableFields
                    .filter(field => field.content_type === 'image')
                    .map(field => [field.field_key, field]));
                const photoKeys = Object.keys(submittedPhotos);
                if (photoKeys.some(key => !imageFields.has(key))) {
                    const error = new Error('Photo selections must match image fields on this page.');
                    error.status = 400;
                    throw error;
                }

                const photoIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                const selectedPhotoIds = [];
                for (const [fieldKey, photoId] of Object.entries(submittedPhotos)) {
                    if (typeof photoId !== 'string' || (photoId !== '' && !photoIdPattern.test(photoId))) {
                        const error = new Error(`Invalid photo selection: ${fieldKey}`);
                        error.status = 400;
                        throw error;
                    }
                    if (photoId) selectedPhotoIds.push(photoId);
                }

                // Image content_value is legacy fallback metadata. It is not an
                // editor-controlled URL; image replacements are stored by photo_id.
                for (const field of imageFields.values()) {
                    if (submitted[field.field_key] !== String(field.content_value ?? '')) {
                        const error = new Error(`Image URLs cannot be entered manually: ${field.field_key}`);
                        error.status = 400;
                        throw error;
                    }
                }

                let selectedPhotoIdSet = new Set();
                if (selectedPhotoIds.length) {
                    const photos = await trx('photo_library')
                        .whereIn('photo_id', [...new Set(selectedPhotoIds)])
                        .select('photo_id');
                    selectedPhotoIdSet = new Set(photos.map(photo => String(photo.photo_id).toLowerCase()));
                    if (selectedPhotoIds.some(photoId => !selectedPhotoIdSet.has(photoId.toLowerCase()))) {
                        const error = new Error('One or more selected photos are no longer available. Reload the photo library and try again.');
                        error.status = 400;
                        throw error;
                    }
                }

                // Require every field to be present.
                if (
                    Object.keys(submitted).length !== expectedKeys.length ||
                    editableFields.some(
                        field => typeof submitted[field.field_key] !== 'string'
                    )
                ) {
                    const error = new Error(
                        'One or more content fields are missing.'
                    );
                    error.status = 400;
                    throw error;
                }

                // Allocate the next version from the full page history, including archived revisions.
                const versionRow = await trx('page_revision')
                    .where('page_id', page.page_id)
                    .max('version_num as max_version')
                    .first();

                const nextVersion =
                    Number(versionRow?.max_version || 0) + 1;

                // Create the draft revision.
                const [revision] = await trx('page_revision')
                    .insert({
                        page_id: page.page_id,
                        version_num: nextVersion,
                        edited_by: req.employee.employee_id,
                        status: 'draft'
                    })
                    .returning('revision_id');

                // Validate submitted content before saving.
                for (const field of editableFields) {
                    const value = submitted[field.field_key];
                    if (value.length > 10000) {
                        const error = new Error(`Content is too long: ${field.field_key}`);
                        error.status = 400;
                        throw error;
                    }
                }

                // Preserve the field metadata and image references.
                const newFields = editableFields.map(field => ({
                    revision_id: revision.revision_id,
                    field_key: field.field_key,
                    content_type: field.content_type,
                    content_value: field.content_type === 'image'
                        ? field.content_value
                        : submitted[field.field_key],
                    photo_id: field.content_type === 'image'
                        ? (submittedPhotos[field.field_key] || field.photo_id)
                        : field.photo_id
                }));

                await trx('page_content').insert(newFields);

                return {
                    revisionId: revision.revision_id,
                    version: nextVersion
                };
            });

            console.log(
                `CMS draft saved: page=${pageName}, revision=${result.revisionId}`
            );

            return res.redirect(
                `/admin/pages/${encodeURIComponent(pageName)}?notice=draft-saved`
            );

        } catch (error) {
            console.error('Unable to save CMS draft:', error.message);

            const status = error.status || 500;

            return res.status(status).send(
                status === 500
                    ? 'Unable to save draft. Please try again.'
                    : error.message
            );
        }
    }
);


// listener
// Start the web listener, then start the optional background inbox receipt worker.
app.listen(port, () => {
    console.log("Server is listening to the client!");
    if (db && inquiryEmail) {
        inquiryEmail.startInquiryEmailWorker(db, {
            region: process.env.INQUIRY_EMAIL_REGION || 'ap-southeast-2',
            from: inquiryEmailFrom,
            replyTo: process.env.INQUIRY_EMAIL_REPLY_TO?.trim()
        });
    }
});
