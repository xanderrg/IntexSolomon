require('dotenv').config({ quiet: true });

const express = require('express');
const app = express();
const path = require("path");
const bodyParser = require("body-parser");
const session = require("express-session");
const multer = require("multer");
const crypto = require('crypto');
const { createInquiry, InquiryValidationError, InquiryReferenceDataError } = require('./db/inquiries');
const { getHomeContent, getImpactContent } = require('./db/public-content');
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
            { id: '1', name: 'WASH Station', metrics: [{ id: '1', name: 'People Served', type: 'integer' }] },
            { id: '2', name: 'School Fee Support', metrics: [] },
            { id: '3', name: 'Business', metrics: [{ id: '4', name: 'Monthly Revenue', type: 'numeric' }] },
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



const db = require('./db/connection');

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

// Serve shared CSS, uploaded media, and other browser assets from /public.
app.use(express.static(path.join(__dirname, 'public')));

// Restrict post-Cognito redirects to pages inside the admin site.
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
            .select('employee_id', 'emp_username', 'emp_first_name', 'emp_last_name', 'admin_role')
            .where({ employee_id: employeeId })
            .first();
        const role = String(employee?.admin_role || '').trim().toLowerCase();
        if (!employee || !['admin', 'editor', 'viewer'].includes(role)) {
            return res.status(403).render('admin/forbidden.ejs');
        }
        req.employee = employee;
        req.session.adminRole = role;
        next();
    } catch (error) {
        console.error('Unable to verify admin access:', error.message);
        return res.status(503).send('Unable to verify staff access right now.');
    }
}

function getSessionRole(req) {
    return String(req.session?.adminRole || req.session?.admin_role || req.session?.role || '').trim().toLowerCase();
}

function requireAdminRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.session?.loggedIn) return res.redirect('/');
        if (!allowedRoles.includes(getSessionRole(req))) {
            return res.status(403).render('admin/forbidden.ejs');
        }
        next();
    };
}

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
        record_delete_failed: 'That record could not be deleted. Refresh and try again.'
    })[code] || '';
}

const adminResources = {
    'project-types': { table: 'project_type', id: 'project_type_id', title: 'Project types', singular: 'project type', editRoles: ['admin', 'editor'] },
    employees: { table: 'employees', id: 'employee_id', title: 'Employees', singular: 'employee', editRoles: ['admin'] },
    projects: { table: 'projects', id: 'project_id', title: 'Projects', singular: 'project', editRoles: ['admin', 'editor'] },
    businesses: { table: 'businesses', id: 'business_id', title: 'Businesses', singular: 'business', editRoles: ['admin', 'editor'] },
    partners: { table: 'partners', id: 'partner_id', title: 'Partners', singular: 'partner', editRoles: ['admin', 'editor'] },
    donors: { table: 'inquiries', id: 'inquiry_id', title: 'Donor inquiries', singular: 'donor inquiry', editRoles: ['admin'], custom: true }
};

function getAdminResource(resource) {
    return Object.hasOwn(adminResources, resource) ? adminResources[resource] : null;
}

function resourceCode(resource, suffix) {
    const prefixes = {
        'project-types': 'project_type', employees: 'employee', projects: 'project',
        businesses: 'business', partners: 'partner', donors: 'donor'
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
        field('emp_note', 'Staff note', 'textarea', values, { maxLength: 2000 })
    ];
    if (resource === 'projects') return [
        field('project_name', 'Project name', 'text', values, { required: true, maxLength: 100 }),
        field('latitude', 'Site latitude', 'number', values, { step: 'any', value: values.latitude ?? values.gps_location?.y }),
        field('longitude', 'Site longitude', 'number', values, { step: 'any', value: values.longitude ?? values.gps_location?.x }),
        field('pillar_id', 'Pillar', 'select', values, { required: true, placeholder: 'Choose a pillar', options: options.pillars || [] }),
        field('project_type_id', 'Project type', 'select', values, { required: true, placeholder: 'Choose a project type', options: options.projectTypes || [] }),
        field('project_description', 'Public description', 'textarea', values, { maxLength: 3000 }),
        field('image_url', 'Image URL or storage path', 'text', values, { maxLength: 1000 }),
        field('image_alt', 'Image alt text', 'text', values, { maxLength: 500, help: 'Describe the image for people using screen readers. Leave blank only if the image is decorative.' }),
        field('is_published', 'Show this project on the public website', 'checkbox', values, { value: values?.is_published !== false })
    ];
    if (resource === 'businesses') return [
        field('business_name', 'Business name', 'text', values, { required: true, maxLength: 100 }),
        field('latitude', 'Site latitude', 'number', values, { step: 'any', value: values.latitude ?? values.gps_location?.y }),
        field('longitude', 'Site longitude', 'number', values, { step: 'any', value: values.longitude ?? values.gps_location?.x }),
        field('pillar_id', 'Pillar', 'select', values, { required: true, placeholder: 'Choose a pillar', options: options.pillars || [] }),
        field('description', 'Public description', 'textarea', values, { maxLength: 3000 }),
        field('num_jobs_created', 'Jobs created', 'number', values, { min: 0, step: '1' }),
        field('image_url', 'Image URL or storage path', 'text', values, { maxLength: 1000 }),
        field('image_alt', 'Image alt text', 'text', values, { maxLength: 500, help: 'Describe the image for people using screen readers. Leave blank only if the image is decorative.' }),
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
    if (resource === 'donors') return [
        field('inquiry_type', 'Donor type', 'select', values, { required: true, options: [{ value: 'donor', label: 'Donor' }, { value: 'funder', label: 'Funder' }] }),
        field('contact_first_name', 'First name', 'text', values, { required: true, maxLength: 100 }),
        field('contact_last_name', 'Last name', 'text', values, { required: true, maxLength: 100 }),
        field('email', 'Email', 'email', values, { required: true, maxLength: 254 }),
        field('contact_phone_number', 'Phone', 'tel', values, { maxLength: 80 }),
        field('country', 'Country', 'text', values, { maxLength: 100 }),
        field('status', 'Status', 'select', values, { required: true, options: ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'].map((value) => ({ value, label: value })) }),
        field('inquiry_message', 'Inquiry note', 'textarea', values, { maxLength: 5000 })
    ];
    return [];
}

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
        if (values.cognito_sub && !/^[a-zA-Z0-9-]{8,80}$/.test(values.cognito_sub)) errors.cognito_sub = 'Enter the stable AWS Cognito user ID.';
        return { values, errors };
    }
    if (resource === 'projects') {
        values.project_name = stringValue('project_name', 100, 'Project name', true);
        values.pillar_id = idValue('pillar_id', 'Pillar', true);
        values.project_type_id = idValue('project_type_id', 'Project type', true);
        values.project_description = stringValue('project_description', 3000, 'Description');
        values.image_url = urlValue('image_url', 'Image URL');
        values.image_alt = stringValue('image_alt', 500, 'Image alt text');
        if (values.image_url && !values.image_alt) errors.image_alt = 'Add alt text for this image.';
        values.is_published = body.is_published === 'true' || body.is_published === 'on';
        return { values, errors };
    }
    if (resource === 'businesses') {
        values.business_name = stringValue('business_name', 100, 'Business name', true);
        values.pillar_id = idValue('pillar_id', 'Pillar', true);
        values.description = stringValue('description', 3000, 'Description');
        const jobs = typeof body.num_jobs_created === 'string' ? body.num_jobs_created.trim() : '';
        values.num_jobs_created = jobs === '' ? null : Number(jobs);
        if (jobs !== '' && (!Number.isInteger(values.num_jobs_created) || values.num_jobs_created < 0)) errors.num_jobs_created = 'Enter a whole number of zero or more.';
        values.image_url = urlValue('image_url', 'Image URL');
        values.image_alt = stringValue('image_alt', 500, 'Image alt text');
        if (values.image_url && !values.image_alt) errors.image_alt = 'Add alt text for this image.';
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
    if (resource === 'donors') {
        values.inquiry_type = ['donor', 'funder'].includes(body.inquiry_type) ? body.inquiry_type : '';
        if (!values.inquiry_type) errors.inquiry_type = 'Choose donor or funder.';
        values.contact_first_name = stringValue('contact_first_name', 100, 'First name', true);
        values.contact_last_name = stringValue('contact_last_name', 100, 'Last name', true);
        values.email = stringValue('email', 254, 'Email', true).toLowerCase();
        if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.email = 'Enter a valid email address.';
        values.contact_phone_number = stringValue('contact_phone_number', 80, 'Phone');
        values.country = stringValue('country', 100, 'Country');
        values.status = ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'].includes(body.status) ? body.status : '';
        if (!values.status) errors.status = 'Choose a status.';
        values.inquiry_message = stringValue('inquiry_message', 5000, 'Inquiry note');
        return { values, errors };
    }
    return { values, errors: { general: 'Unknown record type.' } };
}

// set up bodyParser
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
    if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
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

// The tutorial's allowlist keeps the geocoder limited to the country visitors
// can browse. Cache the single result so repeated map loads do not re-query Nominatim.
const mapCountries = { 'Solomon Islands': 5 };
let cachedCountryLocation;

app.get('/api/country', async (req, res) => {
    const country = req.query.country;

    if (typeof country !== 'string' || !Object.hasOwn(mapCountries, country)) {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (cachedCountryLocation) {
        return res.json(cachedCountryLocation);
    }

    try {
        const geocodeUrl = new URL('https://nominatim.openstreetmap.org/search');
        geocodeUrl.search = new URLSearchParams({
            country,
            format: 'jsonv2',
            limit: '1'
        });
        if (process.env.NOMINATIM_EMAIL) {
            geocodeUrl.searchParams.set('email', process.env.NOMINATIM_EMAIL);
        }

        const response = await fetch(geocodeUrl, {
            headers: {
                'User-Agent': 'SolomonRiseAndCareWebsite/1.0',
                'Accept-Language': 'en'
            },
            signal: AbortSignal.timeout(8000)
        });

        if (!response.ok) {
            console.error(`Nominatim returned HTTP ${response.status}`);
            return res.status(502).json({ error: 'Map location service is unavailable' });
        }

        const places = await response.json();
        if (!places.length) {
            return res.status(404).json({ error: 'Country location was not found' });
        }

        const place = places[0];
        const location = {
            name: country,
            lat: Number(place.lat),
            lon: Number(place.lon),
            zoom: mapCountries[country]
        };

        if (!Number.isFinite(location.lat) || !Number.isFinite(location.lon)) {
            return res.status(502).json({ error: 'Map location service returned invalid coordinates' });
        }

        cachedCountryLocation = location;
        return res.json(location);
    } catch (error) {
        console.error('Unable to retrieve map location:', error.message);
        return res.status(502).json({ error: 'Unable to retrieve map location' });
    }
});

// Map data contract: [{ id, type, name, summary, lat, lon, country }].
// Keep the API normalized so the map does not depend on the Aurora schema shape.
app.get('/api/impact-locations', async (req, res) => {
    const country = req.query.country;
    if (country !== 'Solomon Islands') {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (!db) {
        return res.json({ locations: [], source: 'database-not-configured' });
    }

    try {
        // TODO: bridge approved field-app revisions to their project/business IDs
        // and persisted GPS coordinates, then select only public work in Solomon
        // Islands. The public API contract stays stable when that storage query
        // is implemented. The supplied schema has field_record.gps_location, but
        // current field-app submissions are stored in field_app.revision.payload.
        const projectRows = [];
        const businessRows = [];

        const locations = [...projectRows, ...businessRows]
            .filter((row) => row.country === country)
            .map((row) => ({
                id: String(row.id),
                type: row.type,
                name: row.name,
                summary: row.summary || '',
                lat: Number(row.lat),
                lon: Number(row.lon),
                country: row.country
            }))
            .filter((location) =>
                ['project', 'business'].includes(location.type) &&
                location.name &&
                Number.isFinite(location.lat) &&
                Number.isFinite(location.lon)
            );

        return res.json({ locations, source: 'schema-pending' });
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

app.get('/admin/auth/login', async (req, res) => {
    const config = cognitoAdminConfig();
    if (!config) return res.status(503).render('admin/login.ejs', {
        loginError: 'Admin sign-in is not configured. Set APP_ORIGIN, COGNITO_DOMAIN, and COGNITO_CLIENT_ID.',
        signInConfigured: false
    });

    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    req.session.oauthState = state;
    req.session.oauthVerifier = verifier;
    req.session.oauthReturnTo = safeAdminReturnTo(req.session.adminReturnTo || req.query.returnTo);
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
        prompt: 'login'
    });
    return res.redirect(authorizeUrl.toString());
});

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
            ? await db('employees').select('employee_id', 'admin_role').where({ cognito_sub: userInfo.sub }).first()
            : null;
        const role = String(employee?.admin_role || '').trim().toLowerCase();
        if (!employee || !['admin', 'editor', 'viewer'].includes(role)) {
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

async function formOptionsFor(resource) {
    const options = {};
    if (['projects', 'businesses'].includes(resource)) {
        options.pillars = await db('pillars').select('pillar_id as value', 'pillar_name as label').orderBy('pillar_name');
    }
    if (resource === 'projects') {
        options.projectTypes = await db('project_type')
            .where('is_active', true)
            .select('project_type_id as value', 'project_type_name as label')
            .orderBy('project_type_name');
    }
    return options;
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
        csrfToken: ensureAdminCsrfToken(req)
    });
}

async function fetchDonorInquiry(inquiryId) {
    return db('inquiries as i')
        .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .join('contact as c', 'c.contact_id', 'ic.contact_id')
        .where('i.inquiry_id', inquiryId)
        .whereIn('i.inquiry_type', ['donor', 'funder'])
        .select(
            'i.inquiry_id', 'i.inquiry_type', 'i.inquiry_message', 'i.status', 'i.country',
            'c.contact_id', 'c.contact_first_name', 'c.contact_last_name', 'c.email', 'c.contact_phone_number'
        )
        .first();
}

// All signed-in staff can view the workspace. Viewer accounts see read-only tables.
app.get('/admin', requireLogin, async (req, res) => {
    const role = getSessionRole(req);
    try {
        const [projectTypes, employees, projects, businesses, partners] = await Promise.all([
            db('project_type').select('project_type_id', 'project_type_name', 'project_type_description').orderBy('project_type_name'),
            db('employees').select('employee_id', 'emp_username', 'emp_first_name', 'emp_last_name', 'admin_role').orderBy('emp_last_name').orderBy('emp_first_name'),
            db('projects as p').leftJoin('pillars as pi', 'pi.pillar_id', 'p.pillar_id').leftJoin('project_type as pt', 'pt.project_type_id', 'p.project_type_id')
                .select('p.project_id', 'p.project_name', 'pi.pillar_name', 'pt.project_type_name', 'p.is_published').orderBy('p.project_name'),
            db('businesses as b').leftJoin('pillars as pi', 'pi.pillar_id', 'b.pillar_id')
                .select('b.business_id', 'b.business_name', 'pi.pillar_name', 'b.num_jobs_created', 'b.is_published').orderBy('b.business_name'),
            db('partners').select('partner_id', 'partner_name', 'website_url', 'is_published', 'display_order').orderBy('display_order').orderBy('partner_name')
        ]);
        let donors = [];
        if (['admin', 'viewer'].includes(role)) {
            donors = await db('inquiries as i')
                .join('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
                .join('contact as c', 'c.contact_id', 'ic.contact_id')
                .whereIn('i.inquiry_type', ['donor', 'funder'])
                .select('i.inquiry_id', 'i.inquiry_type', 'i.status', 'i.country', 'c.contact_first_name', 'c.contact_last_name', 'c.email')
                .orderBy('i.inquiry_id', 'desc');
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
                headers: ['ID', 'Name', 'Description'], canManage: mayEdit('project-types'), createUrl: '/admin/manage/project-types/new',
                rows: makeRows('project-types', projectTypes, 'project_type_id', (r) => r.project_type_name, (r) => [r.project_type_id, r.project_type_name, r.project_type_description])
            },
            {
                id: 'employees', title: 'Employees', singular: 'employee',
                description: 'Employee identities are linked to AWS Cognito. Passwords are never stored or shown here.',
                headers: ['ID', 'Name', 'Username', 'Role'], canManage: mayEdit('employees'), createUrl: '/admin/manage/employees/new',
                rows: makeRows('employees', employees, 'employee_id', (r) => `${r.emp_first_name} ${r.emp_last_name}`, (r) => [r.employee_id, `${r.emp_first_name} ${r.emp_last_name}`, r.emp_username, r.admin_role])
            },
            {
                id: 'projects', title: 'Projects', singular: 'project',
                description: 'Public project profiles and their pillar and project type.',
                headers: ['ID', 'Name', 'Pillar', 'Project type', 'Public'], canManage: mayEdit('projects'), createUrl: '/admin/manage/projects/new',
                rows: makeRows('projects', projects, 'project_id', (r) => r.project_name, (r) => [r.project_id, r.project_name, r.pillar_name, r.project_type_name, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'businesses', title: 'Businesses', singular: 'business',
                description: 'Public business profiles. Approved field reports provide current employees and revenue.',
                headers: ['ID', 'Name', 'Pillar', 'Jobs created', 'Public'], canManage: mayEdit('businesses'), createUrl: '/admin/manage/businesses/new',
                rows: makeRows('businesses', businesses, 'business_id', (r) => r.business_name, (r) => [r.business_id, r.business_name, r.pillar_name, r.num_jobs_created, r.is_published ? 'Yes' : 'No'])
            },
            {
                id: 'partners', title: 'Partners', singular: 'partner',
                description: 'Published partner names and logos appear on the Home & About page.',
                headers: ['ID', 'Name', 'Website', 'Public'], canManage: mayEdit('partners'), createUrl: '/admin/manage/partners/new',
                rows: makeRows('partners', partners, 'partner_id', (r) => r.partner_name, (r) => [r.partner_id, r.partner_name, r.website_url, r.is_published ? 'Yes' : 'No'])
            }
        ];
        if (['admin', 'viewer'].includes(role)) {
            managedTables.push({
                id: 'donors', title: 'Donor inquiries', singular: 'donor inquiry',
                description: 'This list includes only donor and funder inquiries, not partnership or student inquiries.',
                headers: ['Inquiry', 'Type', 'Contact', 'Email', 'Country', 'Status'], canManage: mayEdit('donors'), createUrl: '/admin/manage/donors/new',
                rows: makeRows('donors', donors, 'inquiry_id', (r) => `${r.contact_first_name} ${r.contact_last_name}`, (r) => [r.inquiry_id, r.inquiry_type, `${r.contact_first_name} ${r.contact_last_name}`, r.email, r.country, r.status])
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
            adminError: projectTypeNotice(errorCode)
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
    const workers = await db.withSchema('field_app').from('staff as s')
        .leftJoin('assignment as a', function joinAssignment() {
            this.on('a.subject', 's.subject').andOnVal('a.work_id', roster.work.id);
        })
        .select('s.subject', 's.display_name', 's.active', 's.field_access', 'a.work_id')
        .orderBy('s.display_name');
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
        const worker = await db.withSchema('field_app').table('staff')
            .where({ subject, active: true, field_access: true }).first('subject');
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
            : await db(config.table).where({ [config.id]: id }).first();
        if (!record) return res.redirect(`/admin?error=${resourceCode(resource, 'missing')}#${resource}-table`);
        return await renderAdminRecordForm(req, res, { resource, record });
    } catch (error) {
        console.error(`Unable to load ${resource} record:`, error.message);
        return res.status(503).send('The required database tables are not ready.');
    }
});

async function saveDonorInquiry(values, inquiryId = null) {
    return db.transaction(async (trx) => {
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
                country: values.country || null,
                updated_at: trx.fn.now()
            });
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
            country: values.country || null,
            source_page: '/admin'
        }).returning('inquiry_id');
        await trx('inquiry_contact').insert({ inquiry_id: createdInquiry.inquiry_id, contact_id: contactId });
        return createdInquiry.inquiry_id;
    });
}

function adminFormError(error) {
    if (error?.code === '23505' || error?.code === 'DUPLICATE_CONTACT_EMAIL') return 'That name, username, Cognito ID, or email is already in use.';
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
        if (resource === 'donors') await saveDonorInquiry(values);
        else await db(config.table).insert({ ...adminDatabaseValues(resource, values), ...(['project-types', 'projects', 'businesses', 'partners'].includes(resource) ? { updated_at: db.fn.now() } : {}) });
        const success = resourceCode(resource, 'created');
        return res.redirect(303, `/admin?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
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
        if (resource === 'donors') {
            const current = await fetchDonorInquiry(id);
            if (!current) return res.redirect(`/admin?error=donor_missing#donors-table`);
            await saveDonorInquiry(values, id);
        } else {
            const updateValues = { ...adminDatabaseValues(resource, values) };
            if (['project-types', 'projects', 'businesses', 'partners'].includes(resource)) updateValues.updated_at = db.fn.now();
            const changed = await db(config.table).where({ [config.id]: id }).update(updateValues);
            if (!changed) return res.redirect(`/admin?error=${resourceCode(resource, 'missing')}#${resource}-table`);
        }
        const success = resourceCode(resource, 'updated');
        return res.redirect(303, `/admin?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
        console.error(`Unable to update ${resource}:`, error.message);
        return renderAdminRecordForm(req, res, { resource, record: { ...values, [config.id]: id }, formError: adminFormError(error), status: error?.code === '23505' ? 409 : 500 });
    }
});

async function recordIsReferenced(resource, id) {
    if (resource === 'project-types') return Boolean(await db('projects').where({ project_type_id: id }).first('project_id'));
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
        return res.redirect(`/admin?error=employee_in_use#employees-table`);
    }
    try {
        if (await recordIsReferenced(resource, id)) {
            const inUseCode = resourceCode(resource, 'in_use');
            return res.redirect(303, `/admin?error=${encodeURIComponent(inUseCode)}#${resource}-table`);
        }
        if (resource === 'donors') {
            await db.transaction(async (trx) => {
                await trx('inquiry_support').where({ inquiry_id: id }).delete();
                await trx('inquiry_pillar').where({ inquiry_id: id }).delete();
                await trx('inquiry_contact').where({ inquiry_id: id }).delete();
                await trx('inquiries').where({ inquiry_id: id }).whereIn('inquiry_type', ['donor', 'funder']).delete();
            });
        } else {
            await db(config.table).where({ [config.id]: id }).delete();
        }
        const success = resourceCode(resource, 'deleted');
        return res.redirect(303, `/admin?notice=${encodeURIComponent(success)}#${resource}-table`);
    } catch (error) {
        console.error(`Unable to delete ${resource}:`, error.message);
        const inUseCode = resourceCode(resource, 'in_use');
        return res.redirect(303, `/admin?error=${encodeURIComponent(error.code === '23503' ? inUseCode : 'record_delete_failed')}#${resource}-table`);
    }
});

// Public inquiry page; visitors need to reach it without a staff login.
app.get('/get_involved', (req, res) => {
    res.render('get_involved.ejs');
});

// Save a public inquiry across the schema's contact, inquiries, and junction tables.
app.post('/api/inquiries', async (req, res) => {
    if (!db) {
        return res.status(503).json({ error: 'Inquiry submissions are not available yet.' });
    }

    try {
        const result = await createInquiry(db, req.body);
        return res.status(201).json({
            ok: true,
            message: 'Thank you. Your inquiry has been received.',
            inquiryId: result.inquiryId
        });
    } catch (error) {
        if (error instanceof InquiryValidationError) {
            return res.status(400).json({ error: error.message, fields: error.fields });
        }
        if (error instanceof InquiryReferenceDataError) {
            return res.status(503).json({ error: 'Inquiry options are not configured yet.' });
        }

        console.error('Unable to save inquiry:', error.message);
        return res.status(500).json({ error: 'Unable to save your inquiry right now.' });
    }
});

// Public impact page; published businesses and approved field activity are database-driven.
app.get('/our_impact', async (req, res) => {
    if (!db) return res.render('our_impact.ejs');
    try {
        return res.render('our_impact.ejs', await getImpactContent(db));
    } catch (error) {
        console.error('Unable to load impact page content:', error.message);
        return res.render('our_impact.ejs');
    }
});

// route for businesses.ejs (to DISPLAY the page) BUSINESSES ROUTE if need
//app.get('/businesses', requireLogin, (req, res) => {
    //res.render('businesses.ejs');
//});

app.get('/admin/pages', requireLogin, async (req, res) => {
    const role = getSessionRole(req);

    try {
        const pages = await db('pages as p')
            .leftJoin(
                'page_revision as pr',
                'p.published_revision_id',
                'pr.revision_id'
            )
            .select(
                'p.page_id',
                'p.page_name',
                'p.published_revision_id',
                'pr.version_num as published_version'
            )
            .orderBy('p.page_id');

        return res.render('admin-pages.ejs', {
            pages,
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            canEditPages: ['admin', 'editor'].includes(role),
            adminError: null
        });

    } catch (error) {
        console.error('Unable to load CMS pages:', error.message);

        return res.status(503).render('admin-pages.ejs', {
            pages: [],
            currentEmployee: req.employee,
            currentRole: role.charAt(0).toUpperCase() + role.slice(1),
            canEditPages: ['admin', 'editor'].includes(role),
            adminError: 'Unable to load website pages.'
        });
    }
});

// listener
app.listen(port, () => console.log("Server is listening to the client!"));
