const express = require('express');
const multer = require('multer');
const { randomUUID } = require('node:crypto');
const { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDeleteUserCommand } = require('@aws-sdk/client-cognito-identity-provider');
const { syncQualifiedInquiry } = require('./db/inquiries');
const queryField = require('./field/query');
const { siteDetails, getTypes, saveVisit } = require('./field/sites');
const { readPhoto, saveAdminPhoto, clonePhotoToRevision } = require('./field/photos');
const { getFieldDatabaseReliability } = require('./field/cloudwatch-reliability');
const reportUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 512 * 1024, files: 8, fields: 40 } });

const inquiryStatuses = ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'];
const validId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

module.exports = function createAdminWorkspace({ db, requireLogin, requireAdminRoles, requireAdminCsrf, csrfToken }) {
  const router = express.Router();
  const cognito = new CognitoIdentityProviderClient({ region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2' });
  router.use(requireLogin);
  const role = req => String(req.session?.adminRole || '').toLowerCase();
  const actor = req => String(req.employee?.employee_id || req.session?.employeeId || '');
  const base = (req, activePage) => ({ currentEmployee: req.employee,
    currentRole: role(req).replace(/^./, c => c.toUpperCase()), activePage, csrfToken: csrfToken(req) });
  const render = (res, view, data) => res.render(view, data);
  const pillarOrder = ['Education', 'Job Creation', 'Basic Human Needs'];
  const today = () => new Date().toISOString().slice(0, 10);
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const inSolomonBounds = (lat, lon) => lat >= -12.7 && lat <= -5 && lon >= 154.5 && lon <= 167.2;
  const renderProjectCatalog = async (req, res, options = {}) => {
    const activePillar = pillarOrder.includes(req.query.pillar) ? req.query.pillar : 'Education';
    const [types, projectCounts, businessCounts, metricValues, jobCounts] = await Promise.all([
      db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
        .leftJoin('project_metrics as pm', 'pm.project_type_id', 't.project_type_id')
        .leftJoin('metric_type as mt', 'mt.metric_id', 'pm.metric_id')
        .select('t.project_type_id', 't.project_type_name', 't.project_type_description', 't.date_created', 'p.pillar_name')
        .select(db.raw("COALESCE(jsonb_agg(jsonb_build_object('id', mt.metric_id::text, 'name', mt.metric_type_name) ORDER BY mt.metric_type_name) FILTER (WHERE mt.metric_id IS NOT NULL), '[]'::jsonb) AS metrics"))
        .groupBy('t.project_type_id', 'p.pillar_name').orderBy('t.project_type_name'),
      db('projects').select('project_type_id').count({ count: '*' }).groupBy('project_type_id'),
      db('businesses').select('project_type_id').count({ count: '*' }).groupBy('project_type_id'),
      db.raw(`
        SELECT COALESCE(p.project_type_id, b.project_type_id) AS project_type_id,
          COALESCE(p.project_id::text, b.business_id::text) AS instance_id,
          r.field_record_id::text AS field_record_id, r.entry_date, mt.metric_type_name,
          COALESCE(frm.numeric_value, CASE mt.metric_type_name
            WHEN 'People Served' THEN r.people_served::numeric
            WHEN 'School Registrations' THEN r.school_registrations::numeric
            WHEN 'Employee Count' THEN r.employee_count::numeric
            WHEN 'Monthly Revenue' THEN r.monthly_revenue::numeric
            ELSE NULL END) AS numeric_value
        FROM public.field_record r
        LEFT JOIN public.projects p ON p.project_id = r.project_id
        LEFT JOIN public.businesses b ON b.business_id = r.business_id
        JOIN public.project_type t ON t.project_type_id = COALESCE(p.project_type_id, b.project_type_id)
        JOIN public.project_metrics pm ON pm.project_type_id = t.project_type_id
        JOIN public.metric_type mt ON mt.metric_id = pm.metric_id
        LEFT JOIN public.field_record_metric frm ON frm.field_record_id = r.field_record_id AND frm.metric_id = mt.metric_id
        WHERE r.review_status = 'approved'
      `),
      db('businesses').select('project_type_id').sum({ total: 'num_jobs_created' }).groupBy('project_type_id')
    ]);
    const countMap = rows => new Map(rows.map(row => [String(row.project_type_id), Number(row.count || 0)]));
    const projectCountMap = countMap(projectCounts);
    const businessCountMap = countMap(businessCounts);
    const jobsMap = new Map(jobCounts.map(row => [String(row.project_type_id), Number(row.total || 0)]));
    const typeSummaries = new Map();
    for (const row of metricValues.rows) {
      const key = String(row.project_type_id);
      if (!typeSummaries.has(key)) typeSummaries.set(key, new Map());
      const map = typeSummaries.get(key);
      if (!map.has(row.metric_type_name)) map.set(row.metric_type_name, []);
      if (row.numeric_value != null) map.get(row.metric_type_name).push({ ...row, numeric_value: Number(row.numeric_value) });
    }
    const rows = types.filter(type => type.pillar_name === activePillar).map(type => {
      const projectCount = projectCountMap.get(String(type.project_type_id)) || 0;
      const businessCount = businessCountMap.get(String(type.project_type_id)) || 0;
      const isBusiness = type.pillar_name === 'Job Creation';
      const metrics = (type.metrics || []).map(metric => {
        const values = typeSummaries.get(String(type.project_type_id))?.get(metric.name) || [];
        let total = null;
        let footnote = 'sum of approved reports';
        if (/employee count/i.test(metric.name)) {
          const latest = new Map();
          for (const value of values.sort((a, b) => new Date(b.entry_date) - new Date(a.entry_date))) {
            if (!latest.has(value.instance_id)) latest.set(value.instance_id, value.numeric_value);
          }
          total = latest.size ? [...latest.values()].reduce((sum, value) => sum + value, 0) : null;
          footnote = latest.size ? 'latest approved value per business' : 'no approved values yet';
        } else if (/monthly revenue/i.test(metric.name)) {
          const monthOf = value => new Date(value.entry_date).toISOString().slice(0, 7);
          const latestMonth = values.map(monthOf).sort().at(-1);
          const latest = new Map();
          for (const value of values.filter(item => monthOf(item) === latestMonth)
            .sort((a, b) => new Date(b.entry_date) - new Date(a.entry_date))) {
            if (!latest.has(value.instance_id)) latest.set(value.instance_id, value.numeric_value);
          }
          total = latest.size ? [...latest.values()].reduce((sum, value) => sum + value, 0) : null;
          footnote = latestMonth ? `latest month (${latestMonth}) across businesses` : 'no approved values yet';
        } else if (/jobs created/i.test(metric.name)) {
          total = values.length ? values.reduce((sum, value) => sum + value.numeric_value, 0) : jobsMap.get(String(type.project_type_id)) ?? null;
          footnote = values.length ? 'sum of approved reports' : 'current total across businesses';
        } else {
          total = values.length ? values.reduce((sum, value) => sum + value.numeric_value, 0) : null;
          if (total == null) footnote = 'no approved values yet';
        }
        return { name: metric.name, value: total, footnote };
      });
      return { ...type, projectCount, businessCount, instanceCount: projectCount + businessCount, metrics };
    });
    return render(res, 'admin/project-catalog.ejs', { ...base(req, 'project-catalog'), pillarOrder,
      activePillar, rows, canManage: ['admin', 'editor'].includes(role(req)), pageError: options.pageError || null,
      pageNotice: req.query.notice === 'created' ? 'The new record was created.' : '' });
  };

  router.get('/project-catalog', async (req, res) => {
    try { return await renderProjectCatalog(req, res); }
    catch (error) {
      console.error('Unable to load the project catalog:', error.message);
      return res.status(503).render('admin/project-catalog.ejs', { ...base(req, 'project-catalog'), pillarOrder,
        activePillar: pillarOrder.includes(req.query.pillar) ? req.query.pillar : 'Education', rows: [],
        canManage: ['admin', 'editor'].includes(role(req)), pageError: 'Apply the project type catalog expansion migration and ensure the existing metric tables are available.', pageNotice: '' });
    }
  });

  const catalogTypesFor = async pillar => db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
    .where('p.pillar_name', pillar).select('t.project_type_id as value', 't.project_type_name as label').orderBy('t.project_type_name');
  router.get('/project-catalog/new-type', requireAdminRoles('admin', 'editor'), async (req, res) => {
    try {
      const [pillars, metrics] = await Promise.all([
        db('pillars').whereIn('pillar_name', pillarOrder).select('pillar_id as value', 'pillar_name as label'),
        db('metric_type').select('metric_id as value', 'metric_type_name as label', 'metric_value_type').orderBy('metric_type_name')
      ]);
      return render(res, 'admin/project-type-form.ejs', { ...base(req, 'project-catalog'), pillars, metrics, today: today(), values: {}, pageError: null });
    } catch (error) { console.error('Unable to load project type form:', error.message); return res.status(503).send('Project types and metrics are unavailable until the catalog migration is applied.'); }
  });
  router.post('/project-catalog/new-type', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    const values = { project_type_name: String(req.body?.project_type_name || '').trim(),
      project_type_description: String(req.body?.project_type_description || '').trim(),
      pillar_id: String(req.body?.pillar_id || ''), date_created: String(req.body?.date_created || ''),
      metric_ids: [...new Set([].concat(req.body?.metric_ids || []).map(String))] };
    const hasValidDate = validDate(values.date_created);
    const validPillar = validId(values.pillar_id) && (await db('pillars').where({ pillar_id: values.pillar_id }).whereIn('pillar_name', pillarOrder).first('pillar_id'));
    const validMetrics = values.metric_ids.every(id => validId(id));
    if (!values.project_type_name || values.project_type_name.length > 100 || values.project_type_description.length > 2000 ||
        !hasValidDate || !validPillar || !validMetrics || !values.metric_ids.length) {
      const [pillars, metrics] = await Promise.all([
        db('pillars').whereIn('pillar_name', pillarOrder).select('pillar_id as value', 'pillar_name as label'),
        db('metric_type').select('metric_id as value', 'metric_type_name as label', 'metric_value_type').orderBy('metric_type_name')
      ]);
      return res.status(422).render('admin/project-type-form.ejs', { ...base(req, 'project-catalog'), pillars, metrics, today: today(), values,
        pageError: 'Enter a name and date, choose a pillar, and select valid metrics.' });
    }
    try {
      const allowed = await db('metric_type').whereIn('metric_id', values.metric_ids).pluck('metric_id');
      if (allowed.length !== values.metric_ids.length) return res.status(422).send('Choose only listed metrics.');
      await db.transaction(async trx => {
        const [type] = await trx('project_type').insert({ project_type_name: values.project_type_name,
          project_type_description: values.project_type_description || '', pillar_id: values.pillar_id, date_created: values.date_created }).returning('project_type_id');
        if (values.metric_ids.length) await trx('project_metrics').insert(values.metric_ids.map(metric_id => ({ project_type_id: type.project_type_id, metric_id })));
      });
      return res.redirect(303, `/admin/project-catalog?pillar=${encodeURIComponent((await db('pillars').where({ pillar_id: values.pillar_id }).first('pillar_name')).pillar_name)}&notice=created`);
    } catch (error) {
      console.error('Unable to create project type:', error.message);
      return res.status(error.code === '23505' ? 409 : 503).send(error.code === '23505' ? 'That project type already exists.' : 'Unable to save the project type. Check the catalog migration.');
    }
  });

  const renderInstanceForm = async (req, res, kind, values = {}, pageError = null, status = 200) => {
    const pillars = kind === 'project' ? ['Education', 'Basic Human Needs'] : ['Job Creation'];
    const types = (await Promise.all(pillars.map(catalogTypesFor))).flat();
    return res.status(status).render('admin/project-instance-form.ejs', { ...base(req, 'project-catalog'), kind, types,
      today: today(), values, pageError });
  };
  router.get('/project-catalog/new-project', requireAdminRoles('admin', 'editor'), async (req, res) => {
    try { return await renderInstanceForm(req, res, 'project'); }
    catch (error) { console.error('Unable to load project form:', error.message); return res.status(503).send('Project types are unavailable until the catalog migration is applied.'); }
  });
  router.get('/project-catalog/new-business', requireAdminRoles('admin', 'editor'), async (req, res) => {
    try { return await renderInstanceForm(req, res, 'business'); }
    catch (error) { console.error('Unable to load business form:', error.message); return res.status(503).send('Business types are unavailable until the catalog migration is applied.'); }
  });
  const createInstance = kind => async (req, res) => {
    const values = { name: String(req.body?.name || '').trim(), project_type_id: String(req.body?.project_type_id || ''),
      date_created: String(req.body?.date_created || ''), description: String(req.body?.description || '').trim(),
      latitude: String(req.body?.latitude || ''), longitude: String(req.body?.longitude || '') };
    const latitude = Number(values.latitude), longitude = Number(values.longitude);
    const hasValidDate = validDate(values.date_created);
    if (!values.name || values.name.length > 100 || values.description.length > 3000 || !validId(values.project_type_id) || !hasValidDate ||
        !Number.isFinite(latitude) || !Number.isFinite(longitude) || !inSolomonBounds(latitude, longitude)) {
      return renderInstanceForm(req, res, kind, values, 'Enter the name, type, date, and choose a location in Solomon Islands on the map.', 422);
    }
    try {
      const type = await db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
        .where('t.project_type_id', values.project_type_id).first('t.project_type_id', 'p.pillar_id', 'p.pillar_name');
      const isBusiness = type?.pillar_name === 'Job Creation';
      if (!type || isBusiness !== (kind === 'business')) return renderInstanceForm(req, res, kind, values, 'Choose a type from the matching pillar.', 422);
      if (kind === 'project') {
        await db('projects').insert({ project_name: values.name, project_type_id: type.project_type_id, pillar_id: type.pillar_id,
          date_created: values.date_created, project_description: values.description || null,
          gps_location: db.raw('point(?, ?)', [longitude, latitude]), is_published: true });
      } else {
        await db('businesses').insert({ business_name: values.name, project_type_id: type.project_type_id, pillar_id: type.pillar_id,
          date_created: values.date_created, description: values.description || null,
          gps_location: db.raw('point(?, ?)', [longitude, latitude]), is_published: true });
      }
      return res.redirect(303, `/admin/project-catalog?pillar=${encodeURIComponent(type.pillar_name)}&notice=created`);
    } catch (error) {
      console.error(`Unable to create ${kind}:`, error.message);
      return renderInstanceForm(req, res, kind, values, 'The record could not be saved. Confirm the catalog expansion migration is applied.', 503);
    }
  };
  router.post('/project-catalog/new-project', requireAdminRoles('admin', 'editor'), requireAdminCsrf, createInstance('project'));
  router.post('/project-catalog/new-business', requireAdminRoles('admin', 'editor'), requireAdminCsrf, createInstance('business'));

  router.get('/', (req, res) => res.redirect(303, '/admin/dashboard'));
  router.get('/dashboard', async (req, res) => {
    const errors = [];
    const count = async (label, query) => {
      try { return Number((await query()).count || 0); }
      catch (error) { errors.push(label); console.error(`Admin dashboard ${label} count unavailable:`, error.message); return 0; }
    };
    const [pendingReports, openInquiries, pendingContent] = await Promise.all([
      count('field reports', () => queryField(db, "SELECT count(*) FROM field_app.revision WHERE status IN ('pending','conflict')").then(result => result.rows[0])),
      count('inquiries', () => db('inquiries').where(builder => builder.whereNull('status').orWhereIn('status', ['New', 'In Conversation'])).count({ count: '*' }).first()),
      count('stories/photos', () => db('field_content').where('approval_status', 'pending').count({ count: '*' }).first())
    ]);
    let databaseReliability = null;
    const logGroupName = process.env.FIELD_DB_LOG_GROUP;
    const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2';
    const databaseReliabilitySourceConfigured = Boolean(logGroupName);
    if (logGroupName) {
      try {
        databaseReliability = await getFieldDatabaseReliability({ logGroupName, region });
      } catch (error) {
        console.error('Field database reliability unavailable:', error.name || 'CloudWatchError');
      }
    }
    return render(res, 'admin/dashboard.ejs', { ...base(req, 'dashboard'),
      counts: { pendingReports, openInquiries, pendingStoriesPhotos: pendingContent }, errors,
      databaseReliability,
      databaseReliabilitySourceConfigured,
      showEmployees: role(req) === 'admin' });
  });

  router.get('/tables', (req, res, next) => next());
  /*
  router.get('/tables', (req, res) => {
    const tables = [
      ['employees', 'Admin > Employees', 'Staff accounts, roles, and field access.'],
      ['employee_access_audit', 'Admin > Employees', 'Role and access change history.'],
      ['inquiries, contact, inquiry_contact, inquiry_pillar, inquiry_support', 'Admin > Inquiries', 'Public inquiry and contact records; classified by type/status.'],
      ['projects, businesses, project_type', 'Admin > Projects / public site', 'Project and business catalogs; project_type drives field metrics.'],
      ['partners', 'Public Home/About page', 'Published partner names, logos, and ordering.'],
      ['univ_project, university_project_proposal', 'Admin > University proposals', 'Published opportunities and submitted proposals.'],
      ['reports', 'Admin > Reports / public report pages', 'Annual, financial, and governance documents.'],
      ['field_app.work, assignment, staff', 'Admin > Field Reports / Field app', 'Field project setup and assignment.'],
      ['field_app.record, revision, photo', 'Admin > Field Reports / Field app', 'Submitted field reports, review history, and photos.'],
      ['metric_definition, project_type_metric, field_record_metric', 'Admin > Project types / Field Reports', 'Configurable metrics and report values.'],
      ['field_content, field_content_consent', 'Admin > Stories/Photos', 'Stories, photo submissions, and consent.'],
      ['admin_session', 'Admin infrastructure', 'Persistent admin login sessions; not a content page.'],
      ['rate_limit_bucket', 'Public form infrastructure', 'Rate limits for public forms; not an admin content page.']
    ].map(([name, destination, purpose]) => ({ name, destination, purpose }));
    return render(res, 'admin/tables.ejs', { ...base(req, 'tables'), tables });
  });
  */

  const employeeList = () => db('employees').select('employee_id', 'emp_username', 'emp_email', 'emp_first_name', 'emp_last_name',
    'admin_role', 'emp_note', 'cognito_sub', 'field_access', 'field_active')
    .orderBy('emp_last_name').orderBy('emp_first_name');
  const renderEmployees = async (req, res, options = {}) => {
    const employees = await employeeList();
    return res.status(options.status || 200).render('admin/users.ejs', { ...base(req, 'employees'), employees,
      formValues: options.formValues || {}, canInvite: Boolean(process.env.COGNITO_USER_POOL_ID),
      pageError: options.pageError || null,
      pageNotice: options.pageNotice || (req.query.notice === 'invited' ? 'Employee created. Cognito sent the invitation email.' : req.query.notice === 'saved' ? 'Employee role updated.' : req.query.notice === 'field_access_removed' ? 'Field access removed.' : req.query.notice === 'field_access_granted' ? 'Field access granted.' : req.query.notice === 'employee_deleted' ? 'Employee deleted.' : '') });
  };

  router.get('/users', requireAdminRoles('admin'), (req, res) => res.redirect(303, '/admin/employees'));
  router.get('/employees', requireAdminRoles('admin'), async (req, res) => {
    try { return await renderEmployees(req, res); }
    catch (error) {
      console.error('Unable to load admin employees:', error.message);
      return res.status(503).render('admin/users.ejs', { ...base(req, 'employees'), employees: [], formValues: {}, canInvite: false,
        pageNotice: '', pageError: 'The employee table is unavailable. Apply the employee invitation migration, then reload this page.' });
    }
  });

  router.post('/employees', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    const formValues = {
      emp_first_name: String(req.body?.emp_first_name || '').trim(),
      emp_last_name: String(req.body?.emp_last_name || '').trim(),
      emp_email: String(req.body?.emp_email || '').trim().toLowerCase(),
      emp_username: String(req.body?.emp_username || '').trim(),
      admin_role: ['Admin', 'Editor', 'Viewer'].includes(req.body?.admin_role) ? req.body.admin_role : 'Viewer'
    };
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const usernamePattern = /^[A-Za-z0-9._-]{1,128}$/;
    let errorMessage = '';
    if (!formValues.emp_first_name || formValues.emp_first_name.length > 100) errorMessage = 'Enter a first name (100 characters or fewer).';
    else if (!formValues.emp_last_name || formValues.emp_last_name.length > 100) errorMessage = 'Enter a last name (100 characters or fewer).';
    else if (!emailPattern.test(formValues.emp_email) || formValues.emp_email.length > 254) errorMessage = 'Enter a valid email address.';
    else if (!usernamePattern.test(formValues.emp_username)) errorMessage = 'Use a username with letters, numbers, periods, underscores, or hyphens.';
    else if (!process.env.COGNITO_USER_POOL_ID) errorMessage = 'Set COGNITO_USER_POOL_ID on the server before inviting employees.';
    if (errorMessage) return renderEmployees(req, res, { status: 422, formValues, pageError: errorMessage });

    let employeeId;
    let cognitoUserCreated = false;
    try {
      const duplicate = await db('employees')
        .whereRaw('lower(emp_username) = ?', [formValues.emp_username.toLowerCase()])
        .orWhereRaw('lower(emp_email) = ?', [formValues.emp_email])
        .first('employee_id');
      if (duplicate) return renderEmployees(req, res, { status: 409, formValues, pageError: 'That username or email is already assigned to an employee.' });

      const [created] = await db('employees').insert({
        emp_username: formValues.emp_username,
        emp_email: formValues.emp_email,
        emp_password: null,
        emp_first_name: formValues.emp_first_name,
        emp_last_name: formValues.emp_last_name,
        admin_role: formValues.admin_role,
        account_status: 'approved',
        cognito_sub: null,
        field_access: true,
        field_active: true,
        field_display_name: `${formValues.emp_first_name} ${formValues.emp_last_name}`
      }).returning('employee_id');
      employeeId = created.employee_id;

      const createdUser = await cognito.send(new AdminCreateUserCommand({
        UserPoolId: process.env.COGNITO_USER_POOL_ID,
        Username: formValues.emp_username,
        UserAttributes: [
          { Name: 'email', Value: formValues.emp_email },
          { Name: 'given_name', Value: formValues.emp_first_name },
          { Name: 'family_name', Value: formValues.emp_last_name }
        ],
        DesiredDeliveryMediums: ['EMAIL']
      }));
      cognitoUserCreated = true;
      const cognitoSub = createdUser.User?.Attributes?.find(attribute => attribute.Name === 'sub')?.Value;
      if (!cognitoSub) throw new Error('Cognito created the account but did not return its user ID.');

      await db.transaction(async trx => {
        await trx('employees').where({ employee_id: employeeId }).update({ cognito_sub: cognitoSub });
        await trx('employee_access_audit').insert({ employee_id: employeeId, actor_employee_id: actor(req),
          event_type: 'employee_created', old_role: null, new_role: formValues.admin_role });
      });
      return res.redirect(303, '/admin/employees?notice=invited');
    } catch (error) {
      console.error('Unable to create employee invitation:', error.name || error.code || error.message);
      if (cognitoUserCreated) {
        try { await cognito.send(new AdminDeleteUserCommand({ UserPoolId: process.env.COGNITO_USER_POOL_ID, Username: formValues.emp_username })); }
        catch (cleanupError) { console.error('Unable to clean up unlinked Cognito employee:', cleanupError.name || cleanupError.message); }
      }
      if (employeeId != null) {
        try { await db('employees').where({ employee_id: employeeId }).del(); }
        catch (cleanupError) { console.error('Unable to clean up unlinked employee row:', cleanupError.message); }
      }
      const duplicateCode = error.code === '23505' || error.name === 'UsernameExistsException' || error.name === 'AliasExistsException';
      const message = duplicateCode ? 'That username or email is already in use.' :
        error.name === 'NotAuthorizedException' || error.name === 'AccessDeniedException'
          ? 'Beanstalk needs Cognito AdminCreateUser and AdminDeleteUser permission for this user pool.'
          : 'The employee account could not be created. Check the employee migration, Cognito settings, and Beanstalk role permission.';
      try { return await renderEmployees(req, res, { status: 503, formValues, pageError: message }); }
      catch (renderError) { return res.status(503).send(message); }
    }
  });

  router.get(['/users/:id/history', '/employees/:id/history'], requireAdminRoles('admin'), async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const rows = await db('employee_access_audit as a').leftJoin('employees as actor', 'actor.employee_id', 'a.actor_employee_id')
        .where('a.employee_id', req.params.id).select('a.event_type', 'a.old_role', 'a.new_role', 'a.created_at',
          'actor.emp_first_name as actor_first_name', 'actor.emp_last_name as actor_last_name').orderBy('a.created_at', 'desc');
      return res.json(rows);
    } catch (error) { console.error('Unable to load employee history:', error.message); return res.status(503).json({ error: 'Employee history is unavailable until the admin access migration is applied.' }); }
  });

  router.post('/employees/:id/field-access/remove', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try { const count = await db('employees').where({employee_id:req.params.id}).update({field_access:false}); if (!count) return res.sendStatus(404); return res.redirect(303,'/admin/employees?notice=field_access_removed'); }
    catch (error) { console.error('Unable to remove field access:',error.message); return res.status(503).send('Unable to remove Field access.'); }
  });
  router.post('/employees/:id/field-access/grant', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const count = await db('employees').where({ employee_id: req.params.id }).update({ field_access: true, field_active: true });
      if (!count) return res.sendStatus(404);
      return res.redirect(303, '/admin/employees?notice=field_access_granted');
    } catch (error) { console.error('Unable to grant employee Field access:', error.message); return res.status(503).send('Unable to grant Field access.'); }
  });

  router.post('/employees/:id/delete', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || actor(req)===req.params.id) return res.sendStatus(409);
    try { const employee=await db('employees').where({employee_id:req.params.id}).first('emp_username'); if(!employee)return res.sendStatus(404); await db('employees').where({employee_id:req.params.id}).delete(); if(process.env.COGNITO_USER_POOL_ID) await cognito.send(new AdminDeleteUserCommand({UserPoolId:process.env.COGNITO_USER_POOL_ID,Username:employee.emp_username})); return res.redirect(303,'/admin/employees?notice=employee_deleted'); }
    catch(error) { console.error('Unable to delete employee:',error.message); if(error.code==='23503')return res.status(409).send('This employee is referenced by existing records and cannot be deleted.'); return res.status(503).send('Unable to delete this employee.'); }
  });

  router.post(['/users/:id/role', '/employees/:id/role'], requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    const nextRole = String(req.body?.admin_role || '');
    if (!['Admin', 'Editor', 'Viewer'].includes(nextRole)) return res.sendStatus(422);
    if (actor(req) === req.params.id && nextRole !== 'Admin') return res.status(409).send('You cannot remove your own Admin role.');
    try {
      await db.transaction(async trx => {
        const user = await trx('employees').where({ employee_id: req.params.id }).forUpdate().first();
        if (!user || String(user.admin_role || '').toLowerCase() === nextRole.toLowerCase()) return;
        const oldRole = user.admin_role || 'Viewer';
        await trx('employees').where({ employee_id: req.params.id }).update({ admin_role: nextRole });
        await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req),
          event_type: 'role_changed', old_role: oldRole, new_role: nextRole });
      });
      return res.redirect(303, '/admin/employees?notice=saved');
    } catch (error) { console.error('Unable to update employee role:', error.message); return res.status(503).send('Unable to update the role. Check the admin access migration.'); }
  });

  router.get('/inquiries', async (req, res) => {
    try {
      const inquiries = await db('inquiries as i').leftJoin('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .leftJoin('contact as c', 'c.contact_id', 'ic.contact_id')
        .select('i.inquiry_id', 'i.inquiry_type', 'i.status', 'i.inquiry_message', 'i.country', 'i.university', 'i.program',
          'i.organization', 'i.created_at', 'c.contact_first_name', 'c.contact_last_name', 'c.email')
        .orderBy('i.inquiry_id', 'desc');
      const pageNotice = req.query.notice === 'status_updated' ? 'Inquiry status saved.' : '';
      return render(res, 'admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries, statuses: inquiryStatuses, pageError: null, pageNotice });
    } catch (error) {
      console.error('Unable to load inquiries:', error.message);
      return res.status(503).render('admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries: [], statuses: inquiryStatuses, pageError: 'The inquiry tables could not be loaded.', pageNotice: '' });
    }
  });
  router.post('/inquiries/:id/status', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || !inquiryStatuses.includes(req.body?.status)) return res.sendStatus(422);
    try {
      const updated = await db.transaction(async trx => {
        const changed = await trx('inquiries').where({ inquiry_id: req.params.id })
          .update({ status: req.body.status, updated_at: trx.fn.now() });
        if (!changed) return false;
        await syncQualifiedInquiry(trx, req.params.id);
        return true;
      });
      if (!updated) return res.sendStatus(404);
      return res.redirect(303, '/admin/inquiries?notice=status_updated');
    }
    catch (error) { console.error('Unable to update inquiry status:', error.message); return res.status(503).send('Unable to update the inquiry status.'); }
  });

  const reportStatuses = ['pending', 'approved', 'rejected'];
  const parseJson = (value, label) => {
    try { return JSON.parse(String(value || '')); }
    catch {
      const error = new Error('The ' + label + ' values could not be read. Reload the form and try again.');
      error.status = 422;
      throw error;
    }
  };
  const reportTypes = ['visit', 'people_served', 'business_metrics', 'story'];

  router.get('/field-reports', async (req, res) => {
    const activeStatus = reportStatuses.includes(req.query.status) ? req.query.status : 'pending';
    try {
      const { rows } = await queryField(db, `SELECT v.*, w.name, w.pillar,
        COALESCE(NULLIF(e.field_display_name, ''), NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name,
        r.current_revision
        FROM field_app.revision v
        JOIN field_app.record r ON r.id = v.record_id JOIN field_app.work w ON w.id = r.work_id
        JOIN public.employees e ON e.cognito_sub = v.recorded_by
        WHERE (($1 = 'pending' AND v.status IN ('pending','conflict'))
          OR ($1 = 'approved' AND v.status = 'approved' AND r.current_revision = v.id)
          OR ($1 = 'rejected' AND v.status = 'rejected' AND r.current_revision = v.id))
        ORDER BY v.submitted_at DESC LIMIT 200`, [activeStatus]);
      const types = await getTypes(db);
      const metricNames = Object.fromEntries(types.flatMap(type => type.metrics.map(metric => [metric.id, metric.name])));
      return render(res, 'admin/field-reports.ejs', { ...base(req, 'field-reports'),
        reports: rows, canReview: ['admin', 'editor'].includes(role(req)), activeStatus, reportStatuses,
        metricNames, pageError: null });
    } catch (error) {
      console.error('Unable to load admin field reports:', error.message);
      return res.status(503).render('admin/field-reports.ejs', { ...base(req, 'field-reports'),
        reports: [], canReview: ['admin', 'editor'].includes(role(req)), activeStatus, reportStatuses,
        metricNames: {}, pageError: 'The field reports could not be loaded.' });
    }
  });

  router.get('/field-reports/:revision/photos/:photo', requireAdminRoles('admin', 'editor'), async (req, res) => {
    if (!validUuid(req.params.revision) || !validUuid(req.params.photo)) return res.sendStatus(404);
    try {
      const photoColumns = (await queryField(db, `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'field_app' AND table_name = 'photo'`, [])).rows.map(row => row.column_name);
      const { rows } = photoColumns.includes('photo_library_id')
        ? await queryField(db, `SELECT p.jpeg, library.s3_file_key
            FROM field_app.photo p LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
            WHERE p.revision_id = $1 AND p.id = $2`, [req.params.revision, req.params.photo])
        : await queryField(db, `SELECT p.jpeg, NULL::text AS s3_file_key FROM field_app.photo p
            WHERE p.revision_id = $1 AND p.id = $2`, [req.params.revision, req.params.photo]);
      if (!rows.length) return res.sendStatus(404);
      res.set('X-Content-Type-Options', 'nosniff').type('jpeg').send(await readPhoto(rows[0]));
    } catch (error) {
      console.error('Unable to load field report photo:', error.code || error.name);
      return res.sendStatus(404);
    }
  });

  router.get('/field-reports/:id/edit', requireAdminRoles('admin', 'editor'), async (req, res) => {
    if (!validUuid(req.params.id)) return res.sendStatus(404);
    try {
      const { rows } = await queryField(db, `SELECT v.*, w.name, w.pillar, r.current_revision,
        COALESCE(NULLIF(e.field_display_name, ''), NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name
        FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
        JOIN field_app.work w ON w.id = r.work_id
        JOIN public.employees e ON e.cognito_sub = v.recorded_by WHERE v.id = $1`, [req.params.id]);
      const report = rows[0];
      if (!report || !['pending', 'conflict', 'approved', 'rejected'].includes(report.status) ||
          (report.status !== 'conflict' && report.current_revision !== report.id)) return res.sendStatus(404);
      const photoIds = Array.isArray(report.payload?.photos) ? report.payload.photos : [];
      const photos = photoIds.length
        ? (await queryField(db, `SELECT id::text AS id FROM field_app.photo
            WHERE revision_id = $1 AND id = ANY($2::uuid[]) ORDER BY array_position($2::uuid[], id)`,
            [report.id, photoIds])).rows
        : [];
      const types = await getTypes(db);
      const workId = String(report.payload.workId || '');
      const works = (await queryField(db, `SELECT w.id::text AS id, w.kind,
        COALESCE(p.project_name, b.business_name, w.name) AS name,
        COALESCE(t.project_type_id::text, 'unclassified') AS project_type_id,
        (COALESCE(p.gps_location, b.gps_location))[0] AS lon,
        (COALESCE(p.gps_location, b.gps_location))[1] AS lat
        FROM field_app.work w
        LEFT JOIN public.projects p ON p.project_id = w.project_id
        LEFT JOIN public.businesses b ON b.business_id = w.business_id
        LEFT JOIN public.project_type t ON t.project_type_id = COALESCE(p.project_type_id, b.project_type_id)
        WHERE (w.active OR w.id::text = $1) AND (w.project_id IS NOT NULL OR w.business_id IS NOT NULL)
        ORDER BY name`, [workId])).rows;
      const workSites = works.map(site => ({ ...site, project_type_id: site.project_type_id || 'unclassified' }));
      if (workSites.some(site => site.project_type_id === 'unclassified') && !types.some(type => type.id === 'unclassified')) {
        types.push({ id: 'unclassified', name: 'Unclassified sites', metrics: [] });
      }
      const selectedSite = workSites.find(site => site.id === workId);
      const metricType = types.find(type => type.id === String(selectedSite?.project_type_id || report.payload.projectType));
      return render(res, 'admin/field-report-edit.ejs', { ...base(req, 'field-reports'),
        report, photos, metricType: metricType || { name: 'Project type', metrics: [] },
        projectTypes: types, workSites, selectedTypeId: selectedSite?.project_type_id || report.payload.projectType || '',
        returnStatus: report.status === 'conflict' ? 'pending' : report.status, pageError: null });
    } catch (error) {
      console.error('Unable to load field report for editing:', error.stack || error);
      return res.status(503).send('The field report could not be opened for editing.');
    }
  });

  router.post('/field-reports/:id/edit', requireAdminRoles('admin', 'editor'),
    reportUpload.array('newPhotos', 8), requireAdminCsrf, async (req, res) => {
    if (!validUuid(req.params.id)) return res.sendStatus(404);
    const invalid = message => Object.assign(new Error(message), { status: 422 });
    const optionalNumber = (value, label, integer = false, signed = false) => {
      const text = String(value ?? '').trim();
      if (!text) return null;
      const number = Number(text);
      if (!Number.isFinite(number) || (!signed && number < 0) || Math.abs(number) > 1e10 ||
          (integer && !Number.isInteger(number))) throw invalid('Enter a valid value for ' + label + '.');
      return number;
    };
    try {
      const changed = await db.transaction(async trx => {
        const { rows } = await queryField(trx, `SELECT v.*, r.current_revision
          FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
          WHERE v.id = $1 FOR UPDATE OF r, v`, [req.params.id]);
        const version = rows[0];
        if (!version || !['pending', 'conflict', 'approved', 'rejected'].includes(version.status) ||
            (version.status !== 'conflict' && version.current_revision !== version.id)) return null;

        const body = req.body || {};
        const date = String(body.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) ||
            new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) throw invalid('Enter a valid report date.');
        const entryType = String(body.entryType || '');
        if (!reportTypes.includes(entryType)) throw invalid('Choose a valid entry type.');
        const workId = String(body.workId || '');
        if (!/^[1-9]\d{0,18}$/.test(workId) || BigInt(workId) > 9223372036854775807n) {
          throw invalid('Choose a valid project or business.');
        }
        const { rows: siteRows } = await queryField(trx, `SELECT w.id::text, w.kind,
          COALESCE(p.project_name, b.business_name, w.name) AS name,
          w.project_id::text, w.business_id::text, e.employee_id::text,
          t.project_type_id::text, COALESCE(t.project_type_id::text, 'unclassified') AS site_type_id,
          t.project_type_name,
          (COALESCE(p.gps_location, b.gps_location))[0] AS lon,
          (COALESCE(p.gps_location, b.gps_location))[1] AS lat
          FROM field_app.work w JOIN public.employees e ON e.cognito_sub = $1
          LEFT JOIN public.projects p ON p.project_id = w.project_id
          LEFT JOIN public.businesses b ON b.business_id = w.business_id
          LEFT JOIN public.project_type t ON t.project_type_id = COALESCE(p.project_type_id, b.project_type_id)
          WHERE w.id::text = $2`, [version.recorded_by, workId]);
        const site = siteRows[0];
        if (!site?.employee_id || (!site.project_id && !site.business_id)) throw invalid('Choose an available project or business.');
        const projectType = String(body.projectType || '');
        if (projectType !== site.site_type_id) throw invalid('The selected project type does not match that project or business.');
        const note = String(body.note || '').trim();
        let story = String(body.story || '').trim();
        if (note.length > 5000 || story.length > 10000) throw invalid('The note or story is too long.');
        if ((entryType === 'story') !== Boolean(story)) throw invalid('A story is required only for a Story entry.');
        if (entryType !== 'story') story = '';

        const lat = optionalNumber(body.lat, 'latitude', false, true);
        const lon = optionalNumber(body.lon, 'longitude', false, true);
        if ((lat != null && Math.abs(lat) > 90) || (lon != null && Math.abs(lon) > 180)) throw invalid('Enter valid coordinates.');
        const hours = optionalNumber(body.hours, 'hours');
        const people = optionalNumber(body.people, 'people served', true);
        const schoolRegistrations = optionalNumber(body.schoolRegistrations, 'school registrations', true);
        const employees = optionalNumber(body.employees, 'employees', true);
        const revenue = optionalNumber(body.revenue, 'revenue');
        if (schoolRegistrations != null && people != null) throw invalid('Use either people served or school registrations, not both.');

        const types = await getTypes(trx);
        const metricType = types.find(type => type.id === projectType);
        const allowedMetrics = new Set((metricType?.metrics || []).map(metric => metric.id));
        const metrics = parseJson(body.metricsJson, 'configured metric');
        if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics) ||
            Object.entries(metrics).some(([id, value]) => !allowedMetrics.has(id) ||
              !Number.isFinite(value) || value < 0 || value > 1e10)) {
          throw invalid('Use only the configured metrics for this project type, with non-negative numbers.');
        }
        if (entryType === 'people_served' && people == null && schoolRegistrations == null &&
            !Object.keys(metrics).length) throw invalid('Enter the people-served or school-registration value.');
        if (entryType === 'business_metrics' && employees == null && hours == null && revenue == null &&
            !Object.keys(metrics).length) throw invalid('Enter at least one business metric.');

        const oldPhotoIds = Array.isArray(version.payload.photos) ? version.payload.photos : [];
        const keepPhotoIds = parseJson(body.keepPhotoIdsJson, 'photo');
        const newPhotoIds = parseJson(body.newPhotoIdsJson, 'new photo');
        const files = req.files || [];
        if (!Array.isArray(keepPhotoIds) || !Array.isArray(newPhotoIds) ||
            !keepPhotoIds.every(id => validUuid(id) && oldPhotoIds.includes(id)) ||
            newPhotoIds.length !== files.length || !newPhotoIds.every(validUuid) ||
            new Set([...keepPhotoIds, ...newPhotoIds]).size !== keepPhotoIds.length + newPhotoIds.length ||
            keepPhotoIds.length + newPhotoIds.length > 8) throw invalid('Choose no more than eight valid report photos.');
        if (new Set(oldPhotoIds).size !== oldPhotoIds.length) throw invalid('This report has duplicate photo records. Reload it before editing.');
        const photosPresent = keepPhotoIds.length > 0 || newPhotoIds.length > 0;
        const noPeople = body.noPeople === 'on' || body.noPeople === 'true';
        const contentKeys = [...keepPhotoIds, ...newPhotoIds, ...(story ? ['story'] : [])];
        let consents = parseJson(body.consentsJson, 'consent');
        if (!Array.isArray(consents)) throw invalid('Consent details must be a list.');
        if (noPeople) consents = [];
        else {
          const cleaned = [];
          for (const consent of consents) {
            if (!consent || !contentKeys.includes(consent.content)) throw invalid('Each consent entry must refer to an existing photo or story.');
            const subjectFirst = String(consent.subject_first || '').trim();
            const subjectLast = String(consent.subject_last || '').trim();
            const minor = Boolean(consent.minor);
            const guardian = Boolean(consent.guardian);
            const guardianFirst = String(consent.guardian_first || '').trim();
            const guardianLast = String(consent.guardian_last || '').trim();
            if (!subjectFirst || !subjectLast || subjectFirst.length > 150 || subjectLast.length > 150 ||
                (minor && (!guardianFirst || !guardianLast || guardianFirst.length > 150 || guardianLast.length > 150)) ||
                (!minor && (guardian || guardianFirst || guardianLast)) ||
                (minor && consent.content !== 'story' && !guardian)) {
              throw invalid('Complete each person and consent giver name. Photos of children need guardian consent.');
            }
            const grantedBy = minor ? guardianFirst + ' ' + guardianLast : subjectFirst + ' ' + subjectLast;
            const existingGrant = consent.grantedAt && Number.isFinite(Date.parse(consent.grantedAt))
              ? new Date(consent.grantedAt).toISOString() : new Date().toISOString();
            const withdrawnAt = consent.withdrawnAt && Number.isFinite(Date.parse(consent.withdrawnAt))
              ? new Date(consent.withdrawnAt).toISOString() : null;
            cleaned.push({
              id: validUuid(consent.id) ? consent.id : randomUUID(), content: consent.content,
              subject_first: subjectFirst, subject_last: subjectLast, minor, guardian,
              guardian_first: guardian ? guardianFirst : '', guardian_last: guardian ? guardianLast : '',
              granted: true, grantedBy, grantedAt: existingGrant, withdrawnAt,
            });
          }
          const covered = new Set(cleaned.map(consent => consent.content));
          if (!contentKeys.every(content => covered.has(content)) && contentKeys.length) {
            throw invalid('Record consent for each photo or story, or mark that no identifiable people are shown or named.');
          }
          consents = cleaned;
        }
        if (!photosPresent && !story) consents = [];

        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const bytes = file.buffer;
          if (file.mimetype !== 'image/jpeg' || !bytes || bytes.length < 4 ||
              bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
            throw invalid('Photos must be JPEG images. Choose the files again and retry.');
          }
        }
        const newRevisionId = randomUUID();
        const payload = {
          ...version.payload, id: version.record_id, revision: newRevisionId, base: version.id,
          workId, projectType,
          date, entryType, lat, lon, hours, people, schoolRegistrations, employees, revenue,
          note, story, photos: [...keepPhotoIds, ...newPhotoIds], metrics,
          noPeople: photosPresent || story ? noPeople : false,
          consentVersion: 2, consents,
        };
        if (story && !payload.storyContentId) payload.storyContentId = randomUUID();
        const nextStatus = version.status === 'conflict' ? 'pending' : version.status;
        const keptRows = keepPhotoIds.length ? (await queryField(trx, `SELECT id FROM field_app.photo
          WHERE revision_id = $1 AND id = ANY($2::uuid[])`, [version.id, keepPhotoIds])).rows : [];
        if (keptRows.length !== keepPhotoIds.length) throw invalid('One of the selected photos is no longer available. Reload the report and try again.');
        await queryField(trx, `INSERT INTO field_app.revision
          (id, record_id, base_revision, recorded_by, payload, expected_photos, status)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6::uuid[], $7)`,
          [newRevisionId, version.record_id, version.id, version.recorded_by, payload, payload.photos, nextStatus]);
        for (const photoId of keepPhotoIds) {
          await clonePhotoToRevision(trx, { fromRevision: version.id, toRevision: newRevisionId, photo: photoId });
        }
        for (let i = 0; i < files.length; i++) {
          await saveAdminPhoto(trx, { revision: newRevisionId, photo: newPhotoIds[i], bytes: files[i].buffer });
        }
        const consentSignature = rows => (Array.isArray(rows) ? rows : []).map(consent => {
          const [first, ...last] = String(consent.subject || '').trim().split(/\s+/);
          return [consent.id || '', consent.content || '', consent.subject_first || first || '',
            consent.subject_last || last.join(' '), Boolean(consent.minor), Boolean(consent.guardian),
            consent.guardian_first || '', consent.guardian_last || '', consent.grantedBy || '',
            consent.grantedAt || null, consent.withdrawnAt || null];
        });
        const contentChanged = story !== String(version.payload.story || '') ||
          JSON.stringify(payload.photos) !== JSON.stringify(oldPhotoIds) ||
          JSON.stringify(consentSignature(consents)) !== JSON.stringify(consentSignature(version.payload.consents)) ||
          payload.noPeople !== Boolean(version.payload.noPeople);
        if (version.status === 'conflict' && version.current_revision !== version.id) {
          await queryField(trx, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'",
            [version.current_revision]);
        }
        await queryField(trx, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1", [version.id]);
        await queryField(trx, 'UPDATE field_app.record SET work_id = $2, current_revision = $3 WHERE id = $1',
          [version.record_id, workId, newRevisionId]);
        const publicRecord = await trx('field_record').where({ field_record_id: version.record_id }).first('review_status');
        if (publicRecord && nextStatus !== 'approved' && publicRecord.review_status === 'approved') {
          await trx('field_record').where({ field_record_id: version.record_id }).update({ review_status: nextStatus });
        }
        await saveVisit(trx, site, payload, nextStatus);
        if (contentChanged) {
          await trx('field_content').where({ field_record_id: version.record_id })
            .update({ approval_status: 'pending', approved_by: null, approved_at: null });
        }
        if (version.status === 'conflict') {
          await trx('field_record').where({ field_record_id: version.record_id })
            .update({ reviewed_by: null, reviewed_at: null });
        }
        return nextStatus;
      });
      if (!changed) return res.status(409).send('This report changed or is no longer editable. Return to the report list and reload.');
      return res.redirect(303, '/admin/field-reports?status=' + encodeURIComponent(changed));
    } catch (error) {
      if (error.status === 422) return res.status(422).send(error.message);
      console.error('Unable to save admin field report edits:', error.code || error.name);
      return res.status(503).send('The field report changes could not be saved.');
    }
  });

  router.post('/field-reports/:id/status', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    const nextStatus = String(req.body?.status || '');
    if (!validUuid(req.params.id) || !reportStatuses.includes(nextStatus)) return res.sendStatus(422);
    try {
      const changed = await db.transaction(async trx => {
        const { rows } = await queryField(trx, `SELECT v.*, r.current_revision
          FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
          WHERE v.id = $1 FOR UPDATE OF r, v`, [req.params.id]);
        const version = rows[0];
        if (!version || !['pending', 'conflict', 'approved', 'rejected'].includes(version.status) ||
            (version.status !== 'conflict' && version.current_revision !== version.id)) return false;
        if (version.status === 'conflict' && version.current_revision !== version.id) {
          await queryField(trx, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'",
            [version.current_revision]);
          await queryField(trx, 'UPDATE field_app.record SET current_revision = $2 WHERE id = $1',
            [version.record_id, version.id]);
        }
        const site = (await queryField(trx, siteDetails + ' AND w.id = $2',
          [version.recorded_by, version.payload.workId])).rows[0];
        if (!site?.employee_id || (!site.project_id && !site.business_id)) return false;
        const publicRecord = await trx('field_record').where({ field_record_id: version.record_id }).first('review_status');
        if (publicRecord && nextStatus !== 'approved' && publicRecord.review_status === 'approved') {
          await trx('field_record').where({ field_record_id: version.record_id }).update({ review_status: nextStatus });
        }
        await saveVisit(trx, site, version.payload, nextStatus);
        await trx('field_record').where({ field_record_id: version.record_id }).update({
          reviewed_by: nextStatus === 'pending' ? null : actor(req),
          reviewed_at: nextStatus === 'pending' ? null : trx.fn.now(),
        });
        await queryField(trx, 'UPDATE field_app.revision SET status = $2 WHERE id = $1', [version.id, nextStatus]);
        return nextStatus;
      });
      if (!changed) return res.status(409).send('This report changed or could not be updated. Refresh the list.');
      return res.redirect(303, '/admin/field-reports?status=' + encodeURIComponent(changed));
    } catch (error) {
      console.error('Unable to update field report status:', error.code || error.name);
      return res.status(503).send('The field report status could not be changed.');
    }
  });

  router.get('/stories-photos/:id/photo', requireAdminRoles('admin', 'editor'), async (req, res) => {
    if (!(validId(req.params.id) || validUuid(req.params.id))) return res.sendStatus(404);
    try {
      const asset = await db('field_content as fc').leftJoin('photo_library as pl', 'pl.photo_id', 'fc.photo_id')
        .where('fc.content_id', req.params.id).whereNotNull('fc.photo_id').first('pl.s3_file_key');
      if (!asset?.s3_file_key) return res.sendStatus(404);
      res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
        .type('jpeg').send(await readPhoto({ jpeg: null, s3_file_key: asset.s3_file_key }));
    } catch (error) {
      console.error('Unable to load story or photo:', error.code || error.name);
      return res.sendStatus(404);
    }
  });

  router.get('/stories-photos', async (req, res) => {
    const activePillar = pillarOrder.includes(req.query.pillar) ? req.query.pillar : 'Education';
    try {
      const assets = await db('field_content as fc').leftJoin('photo_library as pl', 'pl.photo_id', 'fc.photo_id')
        .leftJoin('content_consent as cc', 'cc.content_id', 'fc.content_id')
        .leftJoin('field_app.record as ar', 'ar.id', 'fc.field_record_id')
        .leftJoin('field_app.work as aw', 'aw.id', 'ar.work_id')
        .leftJoin('projects as ap', 'ap.project_id', 'aw.project_id')
        .leftJoin('businesses as ab', 'ab.business_id', 'aw.business_id')
        .leftJoin('pillars as content_pillar', 'content_pillar.pillar_id', db.raw('COALESCE(ap.pillar_id, ab.pillar_id)'))
        .whereRaw('COALESCE(content_pillar.pillar_name, aw.pillar) = ?', [activePillar])
        .select('fc.content_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', 'fc.approval_status', 'fc.approved_at',
          'aw.name as work_title', db.raw('COALESCE(content_pillar.pillar_name, aw.pillar) AS pillar'), db.raw('ar.current_revision::text as revision_id'))
        .count({ consent_count: 'cc.consent_id' }).count({ withdrawn_count: 'cc.withdrawn_at' })
        .min({ consent_granted_at: 'cc.granted_at' })
        .select(db.raw("string_agg(DISTINCT concat_ws(' ', cc.subject_first, cc.subject_last), ', ') AS consent_people"))
        .select(db.raw("string_agg(DISTINCT cc.granted_by, ', ') AS consent_grantors"))
        .groupBy('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', 'fc.approval_status',
          'fc.approved_at', 'aw.name', 'aw.pillar', 'content_pillar.pillar_name', 'ar.current_revision')
        .orderByRaw("CASE WHEN fc.approval_status = 'pending' THEN 0 ELSE 1 END").orderBy('fc.content_id', 'desc');
      return render(res, 'admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets, canReview: ['admin', 'editor'].includes(role(req)), pillarOrder, activePillar, pageError: null });
    } catch (error) {
      console.error('Unable to load stories and photos:', error.message);
      return res.status(503).render('admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets: [], canReview: ['admin', 'editor'].includes(role(req)), pillarOrder, activePillar, pageError: 'Apply the admin workspace migration and confirm the content/consent tables are present.' });
    }
  });
  router.post('/stories-photos/:id/review', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!(validId(req.params.id) || validUuid(req.params.id))) return res.sendStatus(404);
    const status = req.body?.status;
    if (!['approved', 'rejected'].includes(status)) return res.sendStatus(422);
    try {
      const asset = await db('field_content').where({ content_id: req.params.id }).first('content_id');
      if (!asset) return res.sendStatus(404);
      if (status === 'approved') {
        const consent = await db('content_consent').where({ content_id: req.params.id }).count({ total: '*' }).count({ withdrawn: 'withdrawn_at' }).first();
        if (!Number(consent.total) || Number(consent.withdrawn)) return res.status(409).send('Approval requires current consent, with none withdrawn.');
      }
      await db('field_content').where({ content_id: req.params.id }).update({ approval_status: status,
        approved_by: status === 'approved' ? actor(req) : null, approved_at: status === 'approved' ? db.fn.now() : null });
      const pillar = pillarOrder.includes(req.body?.pillar) ? req.body.pillar : 'Education';
      return res.redirect(303, `/admin/stories-photos?pillar=${encodeURIComponent(pillar)}`);
    } catch (error) { console.error('Unable to review story or photo:', error.message); return res.status(503).send('Unable to update this item. Apply the admin workspace migration first.'); }
  });
  return router;
};
