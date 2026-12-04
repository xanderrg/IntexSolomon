// Staff workspace router. Reads the project catalog and CRM, manages employees, and reviews field submissions using server-side permissions.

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
const inquiryCommunicationTypes = ['Call', 'Email', 'In person', 'Zoom', 'Other'];
const inquiryConversionTarget = type => {
  const value = String(type || '').trim().toLowerCase();
  if (['donor', 'funder'].includes(value)) return 'donor';
  if (['business', 'university', 'partner'].includes(value)) return 'partner';
  return null;
};
const logInquiryActivity = async (trx, { inquiryId, employeeId, activityName, note }) => {
  const type = await trx('inquiry_activity_type').where({ activity_name: activityName }).first('activity_type_id');
  if (!type) throw new Error(`Missing inquiry activity type: ${activityName}`);
  await trx('inquiry_activity').insert({ inquiry_id: inquiryId, employee_id: employeeId,
    activity_type_id: type.activity_type_id, occurred_at: trx.fn.now(), activity_note: note || null });
};


module.exports = function createAdminWorkspace({ db, siteVisitorAnalytics, requireLogin, requireAdminRoles, requireAdminCsrf, csrfToken }) {
  const router = express.Router();
  const cognito = new CognitoIdentityProviderClient({ region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-2' });
  router.use(requireLogin);
  const role = req => String(req.session?.adminRole || '').toLowerCase();
  const actor = req => String(req.employee?.employee_id || req.session?.employeeId || '');
  const base = (req, activePage) => ({ currentEmployee: req.employee,
    currentRole: role(req).replace(/^./, c => c.toUpperCase()), activePage, csrfToken: csrfToken(req) });
  const render = (res, view, data) => res.render(view, data);
  const pillarOrder = ['Education', 'Job Creation', 'Basic Human Needs'];
  const metricDefaults = {
    Education: {
      'People Served': 'Students registered through this project.',
      'Hours Contributed': 'Hours contributed to education through this project.',
    },
    'Job Creation': {
      'Employee Count': 'Current number of employees at this business.',
      'Monthly Revenue': 'Revenue for the latest full month (SBD).',
    },
    'Basic Human Needs': {
      'People Served': 'People served through this basic human needs project.',
      'Hours Contributed': 'Hours contributed to this basic human needs project.',
    },
  };
  const metricRowsForForm = metrics => pillarOrder.flatMap(pillar =>
    metrics.flatMap(metric => {
      const match = Object.entries(metricDefaults[pillar]).find(([name]) =>
        name.toLowerCase() === String(metric.label).trim().toLowerCase());
      return match ? [{ ...metric, allowed_pillar: pillar, default_description: match[1] }] : [];
    }));
  const today = () => new Date().toISOString().slice(0, 10);
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const inSolomonBounds = (lat, lon) => lat >= -12.7 && lat <= -5 && lon >= 154.5 && lon <= 167.2;
  const renderProjectCatalog = async (req, res, options = {}) => {
    const activePillar = pillarOrder.includes(req.query.pillar) ? req.query.pillar : 'Education';
    const [types, projectCounts, businessCounts, metricValues, instances] = await Promise.all([
      db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
        .leftJoin('project_metrics as pm', 'pm.project_type_id', 't.project_type_id')
        .leftJoin('metric_type as mt', 'mt.metric_id', 'pm.metric_id')
        .select('t.project_type_id', 't.project_type_name', 't.project_type_description', 't.date_created', 'p.pillar_name')
        .select(db.raw("COALESCE(jsonb_agg(jsonb_build_object('id', mt.metric_id::text, 'name', mt.metric_type_name) ORDER BY mt.metric_type_name) FILTER (WHERE mt.metric_id IS NOT NULL AND lower(trim(mt.metric_type_name)) NOT IN ('school registrations', 'jobs created')), '[]'::jsonb) AS metrics"))
        .groupBy('t.project_type_id', 'p.pillar_name').orderBy('t.project_type_name'),
      db('projects').select('project_type_id').count({ count: '*' }).groupBy('project_type_id'),
      db('businesses').select('project_type_id').count({ count: '*' }).groupBy('project_type_id'),
      db.raw(`
        SELECT COALESCE(p.project_type_id, b.project_type_id) AS project_type_id,
          COALESCE('project:' || p.project_id::text, 'business:' || b.business_id::text) AS instance_id,
          r.field_record_id::text AS field_record_id, r.entry_date, mt.metric_type_name,
          COALESCE(frm.numeric_value, CASE mt.metric_type_name
            WHEN 'People Served' THEN COALESCE(r.people_served, r.school_registrations)::numeric
            WHEN 'Hours Contributed' THEN r.hours_contributed::numeric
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
      db.raw(`
        SELECT 'project'::text AS instance_kind, p.project_id::text AS instance_id,
          p.project_type_id, p.project_name AS instance_name,
          p.project_description AS instance_description, p.date_created,
          creator.emp_first_name AS created_by_first_name, creator.emp_last_name AS created_by_last_name
        FROM public.projects p
        LEFT JOIN public.employees creator ON creator.employee_id = p.created_by
        UNION ALL
        SELECT 'business'::text AS instance_kind, b.business_id::text AS instance_id,
          b.project_type_id, b.business_name AS instance_name,
          b.description AS instance_description, b.date_created,
          creator.emp_first_name AS created_by_first_name, creator.emp_last_name AS created_by_last_name
        FROM public.businesses b
        LEFT JOIN public.employees creator ON creator.employee_id = b.created_by
      `),
    ]);
    const countMap = rows => new Map(rows.map(row => [String(row.project_type_id), Number(row.count || 0)]));
    const projectCountMap = countMap(projectCounts);
    const businessCountMap = countMap(businessCounts);
    const typeSummaries = new Map();
    for (const row of metricValues.rows) {
      const key = String(row.project_type_id);
      if (!typeSummaries.has(key)) typeSummaries.set(key, new Map());
      const map = typeSummaries.get(key);
      if (!map.has(row.metric_type_name)) map.set(row.metric_type_name, []);
      if (row.numeric_value != null) map.get(row.metric_type_name).push({ ...row, numeric_value: Number(row.numeric_value) });
    }
    const summarizeMetric = (values, metricName) => {
      if (/employee count/i.test(metricName)) {
        const latestByInstance = new Map();
        for (const value of [...values].sort((a, b) => new Date(b.entry_date) - new Date(a.entry_date))) {
          if (!latestByInstance.has(value.instance_id)) latestByInstance.set(value.instance_id, value.numeric_value);
        }
        const total = latestByInstance.size ? [...latestByInstance.values()].reduce((sum, value) => sum + value, 0) : null;
        return { value: total, footnote: total == null ? 'no approved values yet' : 'latest approved value' };
      }
      if (/monthly revenue/i.test(metricName)) {
        const monthOf = value => new Date(value.entry_date).toISOString().slice(0, 7);
        const byMonth = new Map();
        for (const value of [...values].sort((a, b) => new Date(b.entry_date) - new Date(a.entry_date))) {
          const month = monthOf(value);
          if (!byMonth.has(month)) byMonth.set(month, new Map());
          if (!byMonth.get(month).has(value.instance_id)) byMonth.get(month).set(value.instance_id, value.numeric_value);
        }
        const monthlyTotals = [...byMonth].map(([month, byInstance]) => ({
          month, total: [...byInstance.values()].reduce((sum, value) => sum + value, 0),
        })).sort((a, b) => a.month.localeCompare(b.month));
        const latestMonth = monthlyTotals.at(-1);
        return { value: latestMonth?.total ?? null, latestPeriod: latestMonth?.month || null,
          averageValue: monthlyTotals.length ? monthlyTotals.reduce((sum, item) => sum + item.total, 0) / monthlyTotals.length : null,
          footnote: monthlyTotals.length ? `average across ${monthlyTotals.length} reported month${monthlyTotals.length === 1 ? '' : 's'}` : 'no approved values yet' };
      }
      const total = values.length ? values.reduce((sum, value) => sum + value.numeric_value, 0) : null;
      return { value: total, footnote: total == null ? 'no approved values yet' : 'sum of approved reports' };
    };
    const rows = types.filter(type => type.pillar_name === activePillar).map(type => {
      const projectCount = projectCountMap.get(String(type.project_type_id)) || 0;
      const businessCount = businessCountMap.get(String(type.project_type_id)) || 0;
      const metrics = (type.metrics || []).map(metric => {
        const values = typeSummaries.get(String(type.project_type_id))?.get(metric.name) || [];
        const summary = summarizeMetric(values, metric.name);
        if (summary.averageValue !== undefined) return { name: metric.name, ...summary };
        return { name: metric.name, ...summary,
          footnote: /employee count/i.test(metric.name) && summary.value != null ? 'latest approved value per business' : summary.footnote };
      });
      const typeInstances = instances.rows.filter(instance => String(instance.project_type_id) === String(type.project_type_id))
        .sort((a, b) => String(a.instance_name || '').localeCompare(String(b.instance_name || '')))
        .map(instance => {
          const key = `${instance.instance_kind}:${instance.instance_id}`;
          const instanceMetrics = (type.metrics || []).map(metric => {
            const values = typeSummaries.get(String(type.project_type_id))?.get(metric.name) || [];
            const summary = summarizeMetric(values.filter(value => value.instance_id === key), metric.name);
            return { name: metric.name, ...summary };
          });
          return { ...instance, metrics: instanceMetrics };
        });
      return { ...type, projectCount, businessCount, instanceCount: projectCount + businessCount, metrics, instances: typeInstances };
    });
    return render(res, 'admin/project-catalog.ejs', { ...base(req, 'project-catalog'), pillarOrder,
      activePillar, rows, canManage: ['admin', 'editor'].includes(role(req)), pageError: options.pageError || null,
      pageNotice: req.query.notice === 'created' ? 'The new record was created.' : '' });
  };

  // Load project types, their pillar and metrics, and the locations staff can report against.
  router.get('/project-catalog', async (req, res) => {
    try { return await renderProjectCatalog(req, res); }
    catch (error) {
      console.error('Unable to load the project catalog:', error.message);
      return res.status(503).render('admin/project-catalog.ejs', { ...base(req, 'project-catalog'), pillarOrder,
        activePillar: pillarOrder.includes(req.query.pillar) ? req.query.pillar : 'Education', rows: [],
        canManage: ['admin', 'editor'].includes(role(req)), pageError: 'Apply the project type catalog and metric description migrations before using this page.', pageNotice: '' });
    }
  });

  const catalogTypesFor = async pillar => db('project_type as t').join('pillars as p', 'p.pillar_id', 't.pillar_id')
    .where('p.pillar_name', pillar).select('t.project_type_id as value', 't.project_type_name as label')
    .orderByRaw("CASE WHEN lower(t.project_type_name) = 'business' THEN 0 ELSE 1 END").orderBy('t.project_type_name');
  router.get('/project-catalog/new-type', requireAdminRoles('admin', 'editor'), async (req, res) => {
    try {
      const [pillars, metrics] = await Promise.all([
        db('pillars').whereIn('pillar_name', pillarOrder).select('pillar_id as value', 'pillar_name as label'),
        db('metric_type').select('metric_id as value', 'metric_type_name as label', 'metric_value_type').orderBy('metric_type_name')
      ]);
      return render(res, 'admin/project-type-form.ejs', { ...base(req, 'project-catalog'), pillars, metrics: metricRowsForForm(metrics), today: today(), values: {}, pageError: null });
    } catch (error) { console.error('Unable to load project type form:', error.message); return res.status(503).send('Project types and metrics are unavailable until the catalog and metric description migrations are applied.'); }
  });
  // Write catalog definitions and metric associations together so field workers receive a consistent setup.
  router.post('/project-catalog/new-type', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    const metricRows = async () => {
      const rows = await db('metric_type').select('metric_id as value', 'metric_type_name as label', 'metric_value_type').orderBy('metric_type_name');
      return metricRowsForForm(rows);
    };
    const metricDescription = id => String(req.body?.[`metric_description_${id}`] || '').trim();
    const values = { project_type_name: String(req.body?.project_type_name || '').trim(),
      project_type_description: String(req.body?.project_type_description || '').trim(),
      pillar_id: String(req.body?.pillar_id || ''), date_created: String(req.body?.date_created || ''),
      metric_ids: [...new Set([].concat(req.body?.metric_ids || []).map(String))],
      metric_descriptions: Object.fromEntries([].concat(req.body?.metric_ids || []).map(String).map(id => [id, metricDescription(id)])) };
    const hasValidDate = validDate(values.date_created);
    const validPillar = validId(values.pillar_id) && (await db('pillars').where({ pillar_id: values.pillar_id }).whereIn('pillar_name', pillarOrder).first('pillar_id'));
    const validMetrics = values.metric_ids.every(id => validId(id));
    if (!values.project_type_name || values.project_type_name.length > 100 || values.project_type_description.length > 2000 ||
        !hasValidDate || !validPillar || !validMetrics || !values.metric_ids.length ||
        values.metric_ids.some(id => !values.metric_descriptions[id] || values.metric_descriptions[id].length > 300)) {
      const [pillars, metrics] = await Promise.all([
        db('pillars').whereIn('pillar_name', pillarOrder).select('pillar_id as value', 'pillar_name as label'),
        metricRows()
      ]);
      return res.status(422).render('admin/project-type-form.ejs', { ...base(req, 'project-catalog'), pillars, metrics, today: today(), values,
        pageError: 'Enter a name and date, choose a pillar, select its available metrics, and describe each selected metric in 300 characters or fewer.' });
    }
    try {
      const pillar = await db('pillars').where({ pillar_id: values.pillar_id }).first('pillar_name');
      const selectedMetrics = await db('metric_type').whereIn('metric_id', values.metric_ids)
        .select('metric_id', 'metric_type_name');
      const allowed = selectedMetrics.filter(metric => Object.keys(metricDefaults[pillar.pillar_name])
        .some(name => name.toLowerCase() === String(metric.metric_type_name).trim().toLowerCase()))
        .map(metric => String(metric.metric_id));
      if (allowed.length !== values.metric_ids.length) {
        const [pillars, metrics] = await Promise.all([
          db('pillars').whereIn('pillar_name', pillarOrder).select('pillar_id as value', 'pillar_name as label'), metricRows(),
        ]);
        return res.status(422).render('admin/project-type-form.ejs', { ...base(req, 'project-catalog'), pillars, metrics, today: today(), values,
          pageError: 'Choose only the metrics available for the selected pillar.' });
      }
      await db.transaction(async trx => {
        const [type] = await trx('project_type').insert({ project_type_name: values.project_type_name,
          project_type_description: values.project_type_description || '', pillar_id: values.pillar_id, date_created: values.date_created }).returning('project_type_id');
        if (values.metric_ids.length) await trx('project_metrics').insert(values.metric_ids.map(metric_id => ({
          project_type_id: type.project_type_id, metric_id, metric_description: values.metric_descriptions[metric_id],
        })));
      });
      return res.redirect(303, `/admin/project-catalog?pillar=${encodeURIComponent(pillar.pillar_name)}&notice=created`);
    } catch (error) {
      console.error('Unable to create project type:', error.message);
      return res.status(error.code === '23505' ? 409 : 503).send(error.code === '23505' ? 'That project type already exists.' : 'Unable to save the project type. Check that the metric description migration is applied.');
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
    const businessType = kind === 'business' && !req.body?.project_type_id
      ? (await catalogTypesFor('Job Creation')).find(type => type.label.toLowerCase() === 'business')
      : null;
    const values = { name: String(req.body?.name || '').trim(), project_type_id: String(req.body?.project_type_id || businessType?.value || ''),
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
          created_by: actor(req),
          gps_location: db.raw('point(?, ?)', [longitude, latitude]), is_published: true });
      } else {
        await db('businesses').insert({ business_name: values.name, project_type_id: type.project_type_id, pillar_id: type.pillar_id,
          date_created: values.date_created, description: values.description || null,
          created_by: actor(req),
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
  // Collect workspace counts and operational information for staff.
  router.get('/dashboard', async (req, res) => {
    const errors = [];
    const count = async (label, query) => {
      try { return Number((await query()).count || 0); }
      catch (error) { errors.push(label); console.error(`Admin dashboard ${label} count unavailable:`, error.message); return 0; }
    };
    const [pendingReports, openInquiries, overdueInquiries, pendingContent] = await Promise.all([
      count('field reports', () => queryField(db, "SELECT count(*) FROM field_app.revision WHERE status IN ('pending','conflict')").then(result => result.rows[0])),
      count('inquiries', () => db('inquiries').where(builder => builder.whereNull('status').orWhereIn('status', ['New', 'In Conversation'])).count({ count: '*' }).first()),
      count('overdue inquiries', () => db('inquiries')
        .where(builder => builder.whereNull('status').orWhere('status', 'New'))
        .whereRaw("created_at <= NOW() - INTERVAL '5 days'")
        .count({ count: '*' }).first()),
      count('stories/photos', () => queryField(db, `WITH staged_content AS (
          SELECT (v.payload->>'storyContentId')::uuid AS content_id
          FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id AND r.current_revision = v.id
          WHERE v.status IN ('pending', 'conflict') AND NULLIF(BTRIM(v.payload->>'story'), '') IS NOT NULL
            AND v.payload->>'storyContentId' IS NOT NULL
          UNION ALL
          SELECT photo.id::uuid
          FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id AND r.current_revision = v.id
          CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(v.payload->'photos', '[]'::jsonb)) photo(id)
          WHERE v.status IN ('pending', 'conflict')
        ), pending_content AS (
          SELECT fc.content_id FROM public.field_content fc
          LEFT JOIN public.field_content_review review ON review.content_id = fc.content_id
          WHERE COALESCE(review.approval_status, fc.approval_status) = 'pending'
          UNION
          SELECT staged.content_id FROM staged_content staged
          LEFT JOIN public.field_content_review review ON review.content_id = staged.content_id
          WHERE COALESCE(review.approval_status, 'pending') = 'pending'
            AND NOT EXISTS (SELECT 1 FROM public.field_content fc WHERE fc.content_id = staged.content_id)
        ) SELECT COUNT(*)::int AS count FROM pending_content`, []).then(result => result.rows[0]))
    ]);
    const visitorPeriod = ['today', '7d', '30d', '6mo'].includes(req.query.visitorPeriod)
      ? req.query.visitorPeriod : '7d';
    let visitorSeries = null;
    let visitorDataError = false;
    try {
      visitorSeries = await siteVisitorAnalytics.getVisitorSeries(visitorPeriod);
    } catch (error) {
      visitorDataError = true;
      console.error('Public site visitor metric unavailable:', error.name || 'CloudWatchError');
    }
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
      counts: { pendingReports, openInquiries, overdueInquiries, pendingStoriesPhotos: pendingContent }, errors,
      databaseReliability,
      databaseReliabilitySourceConfigured,
      visitorPeriod,
      visitorSeries,
      visitorDataError,
      showEmployees: role(req) === 'admin' });
  });

  router.get('/tables', (req, res) => res.redirect(303, '/admin/dashboard'));

  const employeeList = (includeDeleted = false) => db('employees').select('employee_id', 'emp_username', 'emp_email', 'emp_first_name', 'emp_last_name',
    'admin_role', 'emp_note', 'cognito_sub', 'field_access', 'field_active', 'account_status', 'deleted_at')
    .where(includeDeleted ? { account_status: 'deleted' } : (builder) => builder.whereNot('account_status', 'deleted'))
    .orderBy('emp_last_name').orderBy('emp_first_name');
  const renderEmployees = async (req, res, options = {}) => {
    const view = ['maintain', 'add', 'deleted'].includes(req.query.view) ? req.query.view : 'maintain';
    const [employees, deletedEmployees] = await Promise.all([employeeList(), employeeList(true)]);
    return res.status(options.status || 200).render('admin/users.ejs', { ...base(req, 'employees'), employees,
      deletedEmployees, activeEmployeeView: options.view || view,
      formValues: options.formValues || {}, canInvite: Boolean(process.env.COGNITO_USER_POOL_ID),
      pageError: options.pageError || null,
      pageNotice: options.pageNotice || (req.query.notice === 'invited' ? 'Employee created. Cognito sent the invitation email.' : req.query.notice === 'saved' ? 'Employee role updated.' : req.query.notice === 'field_access_removed' ? 'Field access removed.' : req.query.notice === 'field_access_granted' ? 'Field access granted.' : req.query.notice === 'employee_deleted' ? 'Employee deleted. The account and its history remain in Deleted.' : req.query.notice === 'employee_deleted_cognito_pending' ? 'Site access is disabled, but Cognito could not remove the account. Its email cannot be reused until Cognito deletion succeeds.' : '') });
  };

  router.get('/users', requireAdminRoles('admin'), (req, res) => res.redirect(303, '/admin/employees'));
  router.get('/employees', requireAdminRoles('admin'), async (req, res) => {
    try { return await renderEmployees(req, res); }
    catch (error) {
      console.error('Unable to load admin employees:', error.message);
      return res.status(503).render('admin/users.ejs', { ...base(req, 'employees'), employees: [], deletedEmployees: [],
        activeEmployeeView: ['maintain', 'add', 'deleted'].includes(req.query.view) ? req.query.view : 'maintain', formValues: {}, canInvite: false,
        pageNotice: '', pageError: 'The employee table is unavailable. Apply the employee invitation migration, then reload this page.' });
    }
  });

  // Create employee access through Cognito and record the corresponding profile in PostgreSQL.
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
      const duplicate = await db('employees').whereNot('account_status', 'deleted')
        .andWhere(builder => builder.whereRaw('lower(emp_username) = ?', [formValues.emp_username.toLowerCase()])
          .orWhereRaw('lower(emp_email) = ?', [formValues.emp_email]))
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
        .where('a.employee_id', req.params.id).select('a.event_type', 'a.old_role', 'a.new_role', 'a.old_field_access', 'a.new_field_access', 'a.created_at',
          'actor.emp_first_name as actor_first_name', 'actor.emp_last_name as actor_last_name').orderBy('a.created_at', 'desc');
      return res.json(rows);
    } catch (error) { console.error('Unable to load employee history:', error.message); return res.status(503).json({ error: 'Employee history is unavailable until the admin access migration is applied.' }); }
  });

  router.post('/employees/:id/field-access/remove', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const changed = await db.transaction(async trx => {
        const employee = await trx('employees').where({ employee_id: req.params.id }).whereNot('account_status', 'deleted').forUpdate().first('field_access', 'field_active');
        if (!employee) return null;
        if (employee.field_access || employee.field_active) {
          await trx('employees').where({ employee_id: req.params.id }).update({ field_access: false, field_active: false });
          await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req),
            event_type: 'field_access_removed', old_field_access: Boolean(employee.field_access && employee.field_active), new_field_access: false });
        }
        return true;
      });
      if (!changed) return res.sendStatus(404);
      return res.redirect(303,'/admin/employees?notice=field_access_removed');
    }
    catch (error) { console.error('Unable to remove field access:',error.message); return res.status(503).send('Unable to remove Field access.'); }
  });
  router.post('/employees/:id/field-access/grant', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const changed = await db.transaction(async trx => {
        const employee = await trx('employees').where({ employee_id: req.params.id }).whereNot('account_status', 'deleted').forUpdate().first('field_access', 'field_active');
        if (!employee) return false;
        if (!employee.field_access || !employee.field_active) {
          await trx('employees').where({ employee_id: req.params.id }).update({ field_access: true, field_active: true });
          await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req),
            event_type: 'field_access_granted', old_field_access: Boolean(employee.field_access && employee.field_active), new_field_access: true });
        }
        return true;
      });
      if (!changed) return res.sendStatus(404);
      return res.redirect(303, '/admin/employees?notice=field_access_granted');
    } catch (error) { console.error('Unable to grant employee Field access:', error.message); return res.status(503).send('Unable to grant Field access.'); }
  });

  // Handle employee deletion through the administrator-only route and retain its audit trail.
  router.post('/employees/:id/delete', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || actor(req)===req.params.id) return res.sendStatus(409);
    try {
      const employee = await db('employees').where({ employee_id: req.params.id }).first('employee_id', 'emp_username', 'account_status', 'field_access', 'field_active');
      if (!employee || employee.account_status === 'deleted') return res.sendStatus(404);
      await db.transaction(async trx => {
        await trx('employees').where({ employee_id: req.params.id }).update({ account_status: 'deleted', deleted_at: trx.fn.now(),
          deleted_by: actor(req), field_access: false, field_active: false });
        await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req), event_type: 'employee_deleted',
          old_field_access: Boolean(employee.field_access && employee.field_active), new_field_access: false });
      });
      if (process.env.COGNITO_USER_POOL_ID) {
        try { await cognito.send(new AdminDeleteUserCommand({ UserPoolId: process.env.COGNITO_USER_POOL_ID, Username: employee.emp_username })); }
        catch (cognitoError) {
          console.error('Unable to remove deleted employee from Cognito:', cognitoError.name || cognitoError.message);
          return res.redirect(303, '/admin/employees?view=deleted&notice=employee_deleted_cognito_pending');
        }
      }
      return res.redirect(303, '/admin/employees?view=deleted&notice=employee_deleted');
    } catch(error) { console.error('Unable to delete employee:',error.message); if(error.code==='23503')return res.status(409).send('Unable to retain this employee history.'); return res.status(503).send('Unable to delete this employee.'); }
  });

  router.post(['/users/:id/role', '/employees/:id/role'], requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    const nextRole = String(req.body?.admin_role || '');
    if (!['Admin', 'Editor', 'Viewer'].includes(nextRole)) return res.sendStatus(422);
    if (actor(req) === req.params.id && nextRole !== 'Admin') return res.status(409).send('You cannot remove your own Admin role.');
    try {
      await db.transaction(async trx => {
        const user = await trx('employees').where({ employee_id: req.params.id }).whereNot('account_status', 'deleted').forUpdate().first();
        if (!user || String(user.admin_role || '').toLowerCase() === nextRole.toLowerCase()) return;
        const oldRole = user.admin_role || 'Viewer';
        await trx('employees').where({ employee_id: req.params.id }).update({ admin_role: nextRole });
        await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req),
          event_type: 'role_changed', old_role: oldRole, new_role: nextRole });
      });
      return res.redirect(303, '/admin/employees?notice=saved');
    } catch (error) { console.error('Unable to update employee role:', error.message); return res.status(503).send('Unable to update the role. Check the admin access migration.'); }
  });

  // Join inquiries with contacts, ownership, and lookup values for the CRM list.
  router.get('/inquiries', async (req, res) => {
    const activeInquiryView = req.query.view === 'closed' ? 'closed' : 'open';
    try {
      const [inquiries, eligibleEmployees] = await Promise.all([
        db('inquiries as i').leftJoin('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
          .leftJoin('contact as c', 'c.contact_id', 'ic.contact_id')
          .leftJoin('employees as ae', 'ae.employee_id', 'i.assigned_employee')
          .where(builder => activeInquiryView === 'closed'
            ? builder.where('i.status', 'Closed')
            : builder.whereNull('i.status').orWhereNot('i.status', 'Closed'))
          .select('i.inquiry_id', 'i.inquiry_type', 'i.status', 'i.inquiry_message', 'i.country', 'i.state_province', 'i.university', 'i.program',
            'i.organization', 'i.organization_role', 'i.giving_range', 'i.created_at', 'i.assigned_employee',
            'c.contact_id', 'c.contact_first_name', 'c.contact_last_name', 'c.email', 'c.contact_phone_number',
            'ae.emp_first_name as assigned_first_name', 'ae.emp_last_name as assigned_last_name', 'ae.emp_username as assigned_username')
          .select(db.raw("COALESCE(i.status, 'New') = 'New' AND i.created_at <= NOW() - INTERVAL '5 days' AS is_overdue"))
          .orderByRaw("CASE WHEN COALESCE(i.status, 'New') = 'New' AND i.created_at <= NOW() - INTERVAL '5 days' THEN 0 ELSE 1 END ASC")
          .orderByRaw("CASE WHEN COALESCE(i.status, 'New') = 'New' AND i.created_at <= NOW() - INTERVAL '5 days' THEN i.created_at END ASC NULLS LAST")
          .orderBy('i.created_at', 'desc').orderBy('i.inquiry_id', 'desc'),
        db('employees').whereRaw('LOWER(admin_role) IN (?, ?)', ['admin', 'editor'])
          .select('employee_id', 'emp_first_name', 'emp_last_name', 'emp_username').orderBy('emp_first_name').orderBy('emp_last_name')
      ]);
      let exportAudit = [];
      let exportAuditUnavailable = false;
      if (role(req) === 'admin') {
        try {
          exportAudit = await db('admin_export_audit as a').leftJoin('employees as e', 'e.employee_id', 'a.actor_employee_id')
            .where('a.export_type', 'inquiries_csv')
            .select('a.export_id', 'a.created_at', 'a.record_count', 'e.emp_first_name', 'e.emp_last_name', 'e.emp_username')
            .orderBy('a.created_at', 'desc').limit(10);
        } catch (auditError) {
          exportAuditUnavailable = true;
          console.error('Unable to load inquiry export history:', auditError.message);
        }
      }
      const rows = inquiries.map(item => ({ ...item, conversionTarget: inquiryConversionTarget(item.inquiry_type) }));
      return render(res, 'admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries: rows, eligibleEmployees, activeInquiryView,
        statuses: inquiryStatuses, communicationTypes: inquiryCommunicationTypes, exportAudit, exportAuditUnavailable, pageError: null });
    } catch (error) {
      console.error('Unable to load inquiries:', error.message);
      return res.status(503).render('admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries: [], eligibleEmployees: [], activeInquiryView,
        statuses: inquiryStatuses, communicationTypes: inquiryCommunicationTypes, exportAudit: [], exportAuditUnavailable: false,
        pageError: 'The inquiry tables could not be loaded. Apply the inquiry workflow migration and reload.' });
    }
  });

  // Export selected inquiry data through an admin-only route and record the export.
  router.get('/inquiries/export', requireAdminRoles('admin'), async (req, res) => {
    const csvCell = value => {
      let text = value == null ? '' : String(value);
      // Keep user-submitted text from being interpreted as a spreadsheet formula.
      if (/^[\t\r\n=+@-]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const headers = ['Inquiry ID', 'Received at', 'Type', 'Status', 'Contact first name', 'Contact last name',
      'Email', 'Phone', 'Organization', 'Organization role', 'University', 'Program', 'Giving range',
      'State/province', 'Country', 'Message', 'Assigned employee'];
    try {
      const inquiries = await db('inquiries as i').leftJoin('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .leftJoin('contact as c', 'c.contact_id', 'ic.contact_id')
        .leftJoin('employees as ae', 'ae.employee_id', 'i.assigned_employee')
        .select('i.inquiry_id', 'i.created_at', 'i.inquiry_type', 'i.status', 'i.organization', 'i.organization_role',
          'i.university', 'i.program', 'i.giving_range', 'i.state_province', 'i.country', 'i.inquiry_message',
          'c.contact_first_name', 'c.contact_last_name', 'c.email', 'c.contact_phone_number',
          'ae.emp_first_name as assigned_first_name', 'ae.emp_last_name as assigned_last_name', 'ae.emp_username as assigned_username')
        .orderBy('i.created_at', 'desc').orderBy('i.inquiry_id', 'desc');

      const lines = [headers, ...inquiries.map(item => [
        item.inquiry_id,
        item.created_at ? new Date(item.created_at).toISOString() : '',
        item.inquiry_type,
        item.status || 'New',
        item.contact_first_name,
        item.contact_last_name,
        item.email,
        item.contact_phone_number,
        item.organization,
        item.organization_role,
        item.university,
        item.program,
        item.giving_range,
        item.state_province,
        item.country,
        item.inquiry_message,
        [item.assigned_first_name, item.assigned_last_name].filter(Boolean).join(' ') || item.assigned_username || ''
      ])].map(row => row.map(csvCell).join(','));

      await db('admin_export_audit').insert({
        actor_employee_id: actor(req),
        export_type: 'inquiries_csv',
        record_count: inquiries.length,
        columns_exported: headers
      });

      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="inquiries-' + new Date().toISOString().slice(0, 10) + '.csv"');
      res.set('Cache-Control', 'no-store');
      return res.send('\uFEFF' + lines.join('\r\n'));
    } catch (error) {
      console.error('Unable to export inquiries:', error.message);
      return res.status(503).send('Inquiry export is unavailable. Confirm the inquiry tables and export audit migration are present.');
    }
  });
  router.get('/inquiries/:id/activity', async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const inquiry = await db('inquiries').where({ inquiry_id: req.params.id }).first('inquiry_id');
      if (!inquiry) return res.sendStatus(404);
      const rows = await db('inquiry_activity as a').join('inquiry_activity_type as t', 't.activity_type_id', 'a.activity_type_id')
        .leftJoin('employees as e', 'e.employee_id', 'a.employee_id').where('a.inquiry_id', req.params.id)
        .select('a.activity_id', 'a.activity_note', 'a.occurred_at', 't.activity_name', 'e.emp_first_name', 'e.emp_last_name', 'e.emp_username')
        .orderBy('a.occurred_at', 'desc').orderBy('a.activity_id', 'desc').limit(100);
      return res.json(rows);
    } catch (error) { console.error('Unable to load inquiry activity:', error.message); return res.status(503).json({ error: 'Inquiry activity could not be loaded.' }); }
  });

  // Validate the requested status change and capture the action in inquiry history.
  router.post('/inquiries/:id/status', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || !inquiryStatuses.includes(req.body?.status)) return res.sendStatus(422);
    if (req.body.status === 'Partner/Donor') return res.status(409).send('Use the Partner/Donor confirmation to record an accepted inquiry.');
    const employeeId = actor(req);
    if (!validId(employeeId)) return res.sendStatus(403);
    try {
      const found = await db.transaction(async trx => {
        const inquiry = await trx('inquiries').where({ inquiry_id: req.params.id }).forUpdate().first('inquiry_id', 'status');
        if (!inquiry) return false;
        const oldStatus = inquiry.status || 'New';
        if (oldStatus !== req.body.status) {
          await trx('inquiries').where({ inquiry_id: req.params.id }).update({ status: req.body.status, updated_at: trx.fn.now() });
          await logInquiryActivity(trx, { inquiryId: req.params.id, employeeId, activityName: 'Status changed', note: `Status changed from ${oldStatus} to ${req.body.status}.` });
        }
        return true;
      });
      return found ? res.redirect(303, '/admin/inquiries') : res.sendStatus(404);
    } catch (error) { console.error('Unable to update inquiry status:', error.message); return res.status(503).send('Unable to update the inquiry status. Apply the inquiry workflow migration and try again.'); }
  });

  // Set the employee responsible for follow-up.
  router.post('/inquiries/:id/assignment', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    const nextEmployeeId = String(req.body?.assigned_employee || '').trim() || null;
    if (nextEmployeeId && !validId(nextEmployeeId)) return res.sendStatus(422);
    const employeeId = actor(req);
    if (!validId(employeeId)) return res.sendStatus(403);
    try {
      const result = await db.transaction(async trx => {
        const inquiry = await trx('inquiries').where({ inquiry_id: req.params.id }).forUpdate().first('inquiry_id', 'assigned_employee');
        if (!inquiry) return 'missing';
        if (String(inquiry.assigned_employee || '') === String(nextEmployeeId || '')) return 'unchanged';
        const employeeName = async id => {
          if (!id) return 'Unassigned';
          const person = await trx('employees').where({ employee_id: id }).first('emp_first_name', 'emp_last_name', 'emp_username');
          return person ? ([person.emp_first_name, person.emp_last_name].filter(Boolean).join(' ') || person.emp_username || `Employee ${id}`) : `Employee ${id}`;
        };
        const previousName = await employeeName(inquiry.assigned_employee);
        let nextName = 'Unassigned';
        if (nextEmployeeId) {
          const person = await trx('employees').where({ employee_id: nextEmployeeId }).first('employee_id', 'emp_first_name', 'emp_last_name', 'emp_username', 'admin_role');
          if (!person || !['admin', 'editor'].includes(String(person.admin_role || '').toLowerCase())) return 'invalid_employee';
          nextName = [person.emp_first_name, person.emp_last_name].filter(Boolean).join(' ') || person.emp_username;
        }
        await trx('inquiries').where({ inquiry_id: req.params.id }).update({ assigned_employee: nextEmployeeId, updated_at: trx.fn.now() });
        await logInquiryActivity(trx, { inquiryId: req.params.id, employeeId, activityName: 'Assigned employee',
          note: nextEmployeeId ? `Assigned employee changed from ${previousName} to ${nextName}.` : `Assigned employee ${previousName} was removed.` });
        return 'updated';
      });
      if (result === 'missing') return res.sendStatus(404);
      if (result === 'invalid_employee') return res.status(422).send('Choose an Admin or Editor.');
      return res.redirect(303, '/admin/inquiries');
    } catch (error) { console.error('Unable to assign inquiry:', error.message); return res.status(503).send('Unable to save the assigned employee. Apply the inquiry workflow migration and try again.'); }
  });

  router.post('/inquiries/:id/activities', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || !inquiryCommunicationTypes.includes(req.body?.activity_type)) return res.sendStatus(422);
    const employeeId = actor(req);
    const note = String(req.body?.activity_note || '').trim();
    if (!validId(employeeId) || note.length > 2000) return res.sendStatus(422);
    try {
      const found = await db.transaction(async trx => {
        const inquiry = await trx('inquiries').where({ inquiry_id: req.params.id }).forUpdate().first('inquiry_id');
        if (!inquiry) return false;
        await logInquiryActivity(trx, { inquiryId: req.params.id, employeeId, activityName: req.body.activity_type, note: note || null });
        return true;
      });
      return found ? res.redirect(303, '/admin/inquiries') : res.sendStatus(404);
    } catch (error) { console.error('Unable to record inquiry activity:', error.message); return res.status(503).send('Unable to record the communication. Apply the inquiry workflow migration and try again.'); }
  });

  // Update the inquiry and carry its contact into the qualified relationship workflow.
  router.post('/inquiries/:id/accept', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    const employeeId = actor(req);
    if (!validId(employeeId)) return res.sendStatus(403);
    try {
      const result = await db.transaction(async trx => {
        const inquiry = await trx('inquiries').where({ inquiry_id: req.params.id }).forUpdate()
          .first('inquiry_id', 'inquiry_type', 'status', 'organization', 'university');
        if (!inquiry) return 'missing';
        const destination = inquiryConversionTarget(inquiry.inquiry_type);
        if (!destination) return 'unsupported';
        if (inquiry.status === 'Partner/Donor') return 'already_accepted';
        const link = await trx('inquiry_contact').where({ inquiry_id: req.params.id }).first('contact_id');
        if (!link) return 'missing_contact';
        if (destination === 'donor') {
          await trx('donors').insert({ contact_id: link.contact_id }).onConflict('contact_id').ignore();
        } else {
          const contact = await trx('contact').where({ contact_id: link.contact_id }).first('contact_first_name', 'contact_last_name');
          const fullName = [contact?.contact_first_name, contact?.contact_last_name].filter(Boolean).join(' ');
          await trx('partners').insert({ contact_id: link.contact_id,
            partner_name: inquiry.organization || inquiry.university || fullName || `Partner inquiry ${inquiry.inquiry_id}`,
            is_published: false }).onConflict('contact_id').ignore();
        }
        await trx('inquiries').where({ inquiry_id: req.params.id }).update({ status: 'Partner/Donor', updated_at: trx.fn.now() });
        await syncQualifiedInquiry(trx, req.params.id);
        await logInquiryActivity(trx, { inquiryId: req.params.id, employeeId,
          activityName: destination === 'donor' ? 'Accepted as donor' : 'Accepted as partner',
          note: `Accepted as a ${destination}; added to ${destination === 'donor' ? 'donors' : 'partners'}${destination === 'partner' ? ' as unpublished' : ''}.` });
        return 'accepted';
      });
      if (result === 'missing') return res.sendStatus(404);
      if (result === 'unsupported') return res.status(409).send('This inquiry type cannot be converted to a donor or partner.');
      if (result === 'already_accepted') return res.status(409).send('This inquiry was already accepted.');
      if (result === 'missing_contact') return res.status(409).send('This inquiry has no linked contact record, so it cannot be converted yet.');
      return res.redirect(303, '/admin/inquiries');
    } catch (error) { console.error('Unable to accept inquiry:', error.message); return res.status(503).send('Unable to add this contact. Check the donor/partner schema and inquiry workflow migration.'); }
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

  // Retrieve report revisions by review status and surface conflicting edits for staff to resolve.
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
      const revisionIds = rows.map(row => row.id);
      const photoRows = revisionIds.length
        ? (await queryField(db, `SELECT p.revision_id::text AS revision_id, p.id::text AS photo_id,
            NULLIF(TRIM(library.alt_text), '') AS alt_text
            FROM field_app.photo p LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
            WHERE p.revision_id = ANY($1::uuid[])`, [revisionIds])).rows
        : [];
      const photoAltByReport = new Map();
      for (const photo of photoRows) {
        const key = String(photo.revision_id);
        if (!photoAltByReport.has(key)) photoAltByReport.set(key, {});
        photoAltByReport.get(key)[String(photo.photo_id)] = photo.alt_text || 'user submitted image';
      }
      for (const row of rows) row.photoAltTexts = photoAltByReport.get(String(row.id)) || {};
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
        ? (await queryField(db, `SELECT p.id::text AS id, COALESCE(NULLIF(TRIM(library.alt_text), ''), 'user submitted image') AS alt_text
            FROM field_app.photo p LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
            WHERE p.revision_id = $1 AND p.id = ANY($2::uuid[]) ORDER BY array_position($2::uuid[], p.id)`,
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

  // Save the reviewer’s changes as a new revision, including retained and newly uploaded photos.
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
        const consentExemptContent = noPeople ? [] : (version.payload.consentExemptContent || [])
          .filter(key => contentKeys.includes(key) && (key !== 'story' || story === version.payload.story));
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
          if (!contentKeys.every(content => covered.has(content) || consentExemptContent.includes(content))) {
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
        // Save the edit as a new revision linked to its source so earlier report versions remain traceable.
        const newRevisionId = randomUUID();
        const payload = {
          ...version.payload, id: version.record_id, revision: newRevisionId, base: version.id,
          workId, projectType,
          date, lat, lon, hours, people, schoolRegistrations, employees, revenue,
          note, story, photos: [...keepPhotoIds, ...newPhotoIds], metrics,
          noPeople: photosPresent || story ? noPeople : false,
          consentVersion: 2, consents,
          consentExemptContent: consentExemptContent.filter(key => !consents.some(consent => consent.content === key)),
        };
        delete payload.entryType;
        if (story && !payload.storyContentId) payload.storyContentId = randomUUID();
        const nextStatus = version.status === 'conflict' ? 'pending' : version.status;
        // Check that every retained attachment belongs to the source revision before copying it.
        const keptRows = keepPhotoIds.length ? (await queryField(trx, `SELECT id FROM field_app.photo
          WHERE revision_id = $1 AND id = ANY($2::uuid[])`, [version.id, keepPhotoIds])).rows : [];
        if (keptRows.length !== keepPhotoIds.length) throw invalid('One of the selected photos is no longer available. Reload the report and try again.');
        await queryField(trx, `INSERT INTO field_app.revision
          (id, record_id, base_revision, recorded_by, payload, expected_photos, status)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6::uuid[], $7)`,
          [newRevisionId, version.record_id, version.id, version.recorded_by, payload, payload.photos, nextStatus]);
        // Keep retained photo IDs for existing references and store fresh uploads under their new IDs.
        for (const photoId of keepPhotoIds) {
          await clonePhotoToRevision(trx, { fromRevision: version.id, toRevision: newRevisionId, photo: photoId });
        }
        for (let i = 0; i < files.length; i++) {
          await saveAdminPhoto(trx, { revision: newRevisionId, photo: newPhotoIds[i], bytes: files[i].buffer });
        }
        // Normalize legacy and current name fields before comparing consent records.
        const consentSignature = rows => (Array.isArray(rows) ? rows : []).map(consent => {
          const [first, ...last] = String(consent.subject || '').trim().split(/\s+/);
          return [consent.id || '', consent.content || '', consent.subject_first || first || '',
            consent.subject_last || last.join(' '), Boolean(consent.minor), Boolean(consent.guardian),
            consent.guardian_first || '', consent.guardian_last || '', consent.grantedBy || '',
            consent.grantedAt || null, consent.withdrawnAt || null];
        });
        // Check whether the story, photos, or consent changed enough to require a fresh content review.
        const contentChanged = story !== String(version.payload.story || '') ||
          JSON.stringify(payload.photos) !== JSON.stringify(oldPhotoIds) ||
          JSON.stringify(consentSignature(consents)) !== JSON.stringify(consentSignature(version.payload.consents)) ||
          JSON.stringify(payload.consentExemptContent) !== JSON.stringify(version.payload.consentExemptContent || []) ||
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
        // Reset review decisions for the stored content and for the IDs carried by the new revision.
        if (contentChanged) {
          await trx('field_content').where({ field_record_id: version.record_id })
            .update({ approval_status: 'pending', approved_by: null, approved_at: null });
          const resetContentIds = [...new Set([
            ...(Array.isArray(payload.photos) ? payload.photos : []),
            ...(payload.storyContentId ? [payload.storyContentId] : []),
          ])];
          if (resetContentIds.length) await trx('field_content_review').whereIn('content_id', resetContentIds)
            .update({ approval_status: 'pending', reviewed_by: null, reviewed_at: null });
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

  // Apply the selected review decision to the eligible revision and its shared report data.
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
      if (asset?.s3_file_key) {
        res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
          .type('jpeg').send(await readPhoto({ jpeg: null, s3_file_key: asset.s3_file_key }));
        return;
      }
      const staged = await queryField(db, `SELECT p.jpeg, library.s3_file_key
        FROM field_app.photo p JOIN field_app.revision v ON v.id = p.revision_id
        JOIN field_app.record r ON r.id = v.record_id AND r.current_revision = v.id
        LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
        WHERE p.id = $1 AND v.status IN ('pending', 'conflict') LIMIT 1`, [req.params.id]);
      if (!staged.rows.length) return res.sendStatus(404);
      res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
        .type('jpeg').send(await readPhoto(staged.rows[0]));
    } catch (error) {
      console.error('Unable to load story or photo:', error.code || error.name);
      return res.sendStatus(404);
    }
  });

  // Show each item alongside the consent information used to make an approval decision.
  router.get('/stories-photos', async (req, res) => {
    const activePillar = [...pillarOrder, 'All pillars'].includes(req.query.pillar) ? req.query.pillar : 'All pillars';
    try {
      const materialized = await db('field_content as fc').leftJoin('photo_library as pl', 'pl.photo_id', 'fc.photo_id')
        .leftJoin('field_content_review as review', 'review.content_id', 'fc.content_id')
        .leftJoin('content_consent as cc', 'cc.content_id', 'fc.content_id')
        .leftJoin('field_app.record as ar', 'ar.id', 'fc.field_record_id')
        .leftJoin('field_app.revision as current_revision', 'current_revision.id', 'ar.current_revision')
        .leftJoin('field_app.work as aw', 'aw.id', 'ar.work_id')
        .leftJoin('projects as ap', 'ap.project_id', 'aw.project_id')
        .leftJoin('businesses as ab', 'ab.business_id', 'aw.business_id')
        .leftJoin('pillars as content_pillar', 'content_pillar.pillar_id', db.raw('COALESCE(ap.pillar_id, ab.pillar_id)'))
        .whereRaw("(? = 'All pillars' OR COALESCE(content_pillar.pillar_name, aw.pillar) = ?)", [activePillar, activePillar])
        .select('fc.content_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', db.raw("NULLIF(TRIM(pl.alt_text), '') AS alt_text"),
          db.raw('COALESCE(review.approval_status, fc.approval_status) AS approval_status'),
          db.raw('COALESCE(review.reviewed_at, fc.approved_at) AS approved_at'),
          'aw.name as work_title', 'current_revision.submitted_at',
          db.raw('COALESCE(content_pillar.pillar_name, aw.pillar) AS pillar'), db.raw('ar.current_revision::text as revision_id'))
        .count({ consent_count: 'cc.consent_id' }).count({ withdrawn_count: 'cc.withdrawn_at' })
        .min({ consent_granted_at: 'cc.granted_at' })
        .select(db.raw("string_agg(DISTINCT concat_ws(' ', cc.subject_first, cc.subject_last), ', ') AS consent_people"))
        .select(db.raw("string_agg(DISTINCT cc.granted_by, ', ') AS consent_grantors"))
        .groupBy('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', 'pl.alt_text',
          'review.approval_status', 'fc.approval_status', 'review.reviewed_at', 'fc.approved_at',
          'aw.name', 'aw.pillar', 'content_pillar.pillar_name', 'ar.current_revision', 'current_revision.submitted_at');
      const staged = await queryField(db, `SELECT v.id::text AS revision_id, v.record_id::text AS field_record_id,
          v.submitted_at,
          v.payload, v.status AS report_status, w.name AS work_title, w.pillar
        FROM field_app.revision v
        JOIN field_app.record r ON r.id = v.record_id AND r.current_revision = v.id
        JOIN field_app.work w ON w.id = r.work_id
        WHERE v.status IN ('pending', 'conflict') AND ($1 = 'All pillars' OR w.pillar = $1)
        ORDER BY v.submitted_at DESC`, [activePillar]);
      const materializedIds = new Set(materialized.map(item => String(item.content_id)));
      const stagedItems = [];
      for (const report of staged.rows) {
        const payload = report.payload || {};
        const photos = Array.isArray(payload.photos) ? payload.photos : [];
        const photoRows = photos.length ? (await queryField(db, `SELECT p.id::text AS content_id,
            p.photo_library_id AS photo_id, library.s3_file_key, library.alt_text
          FROM field_app.photo p LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
          WHERE p.revision_id = $1 AND p.id = ANY($2::uuid[])`, [report.revision_id, photos])).rows : [];
        const content = [
          ...(typeof payload.story === 'string' && payload.story.trim() && payload.storyContentId
            ? [{ content_id: payload.storyContentId, story_text: payload.story, photo_id: null, s3_file_key: null }] : []),
          ...photoRows.map(photo => ({ ...photo, photo_id: photo.photo_id || photo.content_id,
            alt_text: photo.alt_text || 'user submitted image', story_text: null })),
        ];
        for (const item of content) {
          if (materializedIds.has(String(item.content_id))) continue;
          const consents = (Array.isArray(payload.consents) ? payload.consents : [])
            .filter(consent => String(consent.content === 'story' ? payload.storyContentId : consent.content) === String(item.content_id));
          const currentConsents = consents.filter(consent => !consent.withdrawnAt);
          stagedItems.push({
            ...item, field_record_id: report.field_record_id, revision_id: report.revision_id,
            work_title: report.work_title, pillar: report.pillar,
            approval_status: 'pending', approved_at: null,
            consent_count: consents.length, withdrawn_count: consents.length - currentConsents.length,
            consent_people: [...new Set(consents.map(consent => consent.subject ||
              [consent.subject_first, consent.subject_last].filter(Boolean).join(' ')).filter(Boolean))].join(', '),
            consent_grantors: [...new Set(consents.map(consent => consent.grantedBy).filter(Boolean))].join(', '),
            consent_granted_at: consents.map(consent => consent.grantedAt).filter(Boolean).sort()[0] || null,
          });
        }
      }
      const stagedContentIds = stagedItems.map(item => item.content_id);
      if (stagedContentIds.length) {
        const reviews = await db('field_content_review').whereIn('content_id', stagedContentIds)
          .select('content_id', 'approval_status', 'reviewed_at');
        const reviewById = new Map(reviews.map(review => [String(review.content_id), review]));
        for (const item of stagedItems) {
          const review = reviewById.get(String(item.content_id));
          if (review) {
            item.approval_status = review.approval_status;
            item.approved_at = review.reviewed_at;
          }
        }
      }
      const assets = [...stagedItems, ...materialized];
      assets.sort((a, b) => {
        const aTime = a.submitted_at ? new Date(a.submitted_at).getTime() : 0;
        const bTime = b.submitted_at ? new Date(b.submitted_at).getTime() : 0;
        return bTime - aTime || String(a.content_id).localeCompare(String(b.content_id));
      });
      return render(res, 'admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets, canReview: ['admin', 'editor'].includes(role(req)), pillarOrder, activePillar, pageError: null });
    } catch (error) {
      console.error('Unable to load stories and photos:', error.message);
      return res.status(503).render('admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets: [], canReview: ['admin', 'editor'].includes(role(req)), pillarOrder, activePillar, pageError: 'Apply the field content review migration and confirm the content/consent tables are present.' });
    }
  });
  // Check consent on the server before allowing a reviewer to approve content.
  router.post('/stories-photos/:id/review', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!(validId(req.params.id) || validUuid(req.params.id))) return res.sendStatus(404);
    const status = req.body?.status;
    if (!['approved', 'rejected'].includes(status)) return res.sendStatus(422);
    try {
      // Look for a stored content row first, then check the current staged revision for the same ID.
      const asset = await db('field_content').where({ content_id: req.params.id }).first('content_id');
      const staged = asset ? null : await queryField(db, `SELECT v.id, v.record_id, v.payload
        FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id AND r.current_revision = v.id
        WHERE v.status IN ('pending', 'conflict') AND (
          v.payload->>'storyContentId' = $1 OR EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(COALESCE(v.payload->'photos', '[]'::jsonb)) p(id) WHERE p.id = $1
          )
        ) LIMIT 1`, [req.params.id]);
      if (!asset && !staged?.rows.length) return res.sendStatus(404);
      if (status === 'approved') {
        const consent = asset
          ? await db('content_consent').where({ content_id: req.params.id }).count({ total: '*' }).count({ withdrawn: 'withdrawn_at' }).first()
          : null;
        // For staged content, match consent by photo ID or by the story ID from the revision.
        const stagedPayload = staged?.rows[0]?.payload || {};
        const stagedConsents = stagedPayload.consents?.filter(item =>
          String(item.content === 'story' ? stagedPayload.storyContentId : item.content) === req.params.id) || [];
        const total = asset ? Number(consent.total) : stagedConsents.length;
        const withdrawn = asset ? Number(consent.withdrawn) : stagedConsents.filter(item => item.withdrawnAt).length;
        if (!total || withdrawn) return res.status(409).send('Approval requires current consent, with none withdrawn.');
      }
      await db.transaction(async trx => {
        const review = { content_id: req.params.id, approval_status: status,
          reviewed_by: actor(req), reviewed_at: trx.fn.now() };
        await trx('field_content_review').insert(review).onConflict('content_id').merge();
        if (asset) await trx('field_content').where({ content_id: req.params.id }).update({ approval_status: status,
          approved_by: status === 'approved' ? actor(req) : null, approved_at: status === 'approved' ? trx.fn.now() : null });
      });
      const pillar = [...pillarOrder, 'All pillars'].includes(req.body?.pillar) ? req.body.pillar : 'All pillars';
      return res.redirect(303, `/admin/stories-photos?pillar=${encodeURIComponent(pillar)}`);
    } catch (error) { console.error('Unable to review story or photo:', error.message); return res.status(503).send('Unable to update this item. Apply the field content review migration first.'); }
  });
  return router;
};
