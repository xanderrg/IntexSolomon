// Field site catalog queries and write operations. Connects selectable sites and synced report revisions to the shared PostgreSQL schema.

const { randomUUID } = require('node:crypto');
const query = require('./query');
const monitoredTransaction = require('./monitoredTransaction');

const siteDetails = `
  SELECT w.id::text, w.kind, COALESCE(p.project_name, b.business_name, w.name) AS name,
    w.project_id::text, w.business_id::text, e.employee_id::text,
    t.project_type_id::text, COALESCE(t.project_type_id::text, 'unclassified') AS site_type_id,
    t.project_type_name,
    (COALESCE(p.gps_location, b.gps_location))[0] AS lon,
    (COALESCE(p.gps_location, b.gps_location))[1] AS lat
  FROM field_app.work w
  JOIN public.employees e ON e.cognito_sub = $1
  LEFT JOIN public.projects p ON p.project_id = w.project_id
  LEFT JOIN public.businesses b ON b.business_id = w.business_id
  LEFT JOIN public.project_type t ON t.project_type_id = COALESCE(p.project_type_id, b.project_type_id)
  WHERE w.active
`;

// Load types and their configured metrics so the field form can adapt to the selected site.
async function getTypes(db) {
  const { rows } = await query(db, `
    SELECT t.project_type_id::text AS id, t.project_type_name AS name, pi.pillar_name AS pillar,
      COALESCE(jsonb_agg(jsonb_build_object('id', m.metric_id::text, 'name', m.metric_type_name,
        'type', m.metric_value_type, 'description', pm.metric_description,
        'legacyOnly', lower(trim(m.metric_type_name)) IN ('school registrations', 'jobs created')) ORDER BY m.metric_type_name)
        FILTER (WHERE m.metric_id IS NOT NULL), '[]'::jsonb) AS metrics
    FROM public.project_type t
    LEFT JOIN public.pillars pi ON pi.pillar_id = t.pillar_id
    LEFT JOIN public.project_metrics pm USING (project_type_id)
    LEFT JOIN public.metric_type m USING (metric_id)
    GROUP BY t.project_type_id, pi.pillar_name ORDER BY t.project_type_id
  `);
  return rows;
}

// Align the field catalog with the shared project and business records used by Admin.
async function registerSites(db) {
  // Give each shared site a stable field-app ID without changing existing assignments.
  await query(db, `
    INSERT INTO field_app.work (kind, name, pillar, project_id)
    SELECT 'project', COALESCE(p.project_name, 'Project ' || p.project_id),
      CASE lower(pi.pillar_name) WHEN 'education' THEN 'Education'
        WHEN 'job creation' THEN 'Job Creation' ELSE 'Basic Human Needs' END, p.project_id
    FROM public.projects p LEFT JOIN public.pillars pi USING (pillar_id)
    WHERE NOT EXISTS (SELECT 1 FROM field_app.work w WHERE w.project_id = p.project_id)
    ON CONFLICT (project_id) DO NOTHING
  `);
  await query(db, `
    INSERT INTO field_app.work (kind, name, pillar, business_id)
    SELECT 'business', COALESCE(b.business_name, 'Business ' || b.business_id), 'Job Creation', b.business_id
    FROM public.businesses b WHERE NOT EXISTS (SELECT 1 FROM field_app.work w WHERE w.business_id = b.business_id)
    ON CONFLICT (business_id) DO NOTHING
  `);
  await db.raw(`
    UPDATE field_app.work w SET pillar = pi.pillar_name
    FROM public.projects p JOIN public.pillars pi ON pi.pillar_id = p.pillar_id
    WHERE w.project_id = p.project_id AND w.pillar IS DISTINCT FROM pi.pillar_name
  `);
  await db.raw(`
    UPDATE field_app.work w SET pillar = pi.pillar_name
    FROM public.businesses b JOIN public.pillars pi ON pi.pillar_id = b.pillar_id
    WHERE w.business_id = b.business_id AND w.pillar IS DISTINCT FROM pi.pillar_name
  `);
}

// Build the staff-specific setup response the browser stores for offline use.
async function getSetup(db, staff, sessionUntil) {
  await registerSites(db);
  const [sites, types] = await Promise.all([
    query(db, siteDetails + ' AND (w.project_id IS NOT NULL OR w.business_id IS NOT NULL) ORDER BY name', [staff.subject]),
    getTypes(db),
  ]);
  if (sites.rows.some(site => site.site_type_id === 'unclassified')) {
    types.push({ id: 'unclassified', name: 'Unclassified sites', metrics: [] });
  }
  return { owner: staff.subject, name: staff.display_name, sessionUntil,
    works: sites.rows.map(site => ({
      id: site.id, name: site.name, kind: site.kind, project_type_id: site.site_type_id,
      lat: site.lat, lon: site.lon,
    })), types,
    readyUntil: Date.now() + 45 * 86400_000 };
}

// Create the business and its field-work link together, reusing the same site on a retried request.
async function createBusiness(db, staff, { id, name, projectType, lat, lon }) {
  return monitoredTransaction(db, async trx => {
    // Existing business IDs are entered manually. Serialize allocation with other inserts.
    await trx.raw('LOCK TABLE public.businesses IN SHARE ROW EXCLUSIVE MODE');
    const businesses = () => trx.withSchema('public').table('businesses');
    const existing = await businesses().where('field_creation_id', id).first('business_id');
    if (existing) {
      const { rows } = await query(trx, siteDetails + ' AND w.business_id = $2',
        [staff.subject, existing.business_id]);
      return rows[0] || null;
    }
    const type = await trx.withSchema('public').table('project_type as t')
      .join('pillars as p', 'p.pillar_id', 't.pillar_id')
      .where('t.project_type_id', projectType).whereRaw("lower(trim(p.pillar_name)) = 'job creation'")
      .first('t.project_type_id', 'p.pillar_id');
    if (!type) throw Object.assign(new Error('Choose a Job Creation business type.'), { code: 'field_business_type_invalid' });

    const values = {
      business_name: name, project_type_id: type.project_type_id, pillar_id: type.pillar_id, is_published: false,
      gps_location: trx.raw('point(?, ?)', [lon, lat]), field_creation_id: id,
    };
    const { rows } = await trx.raw(`
      SELECT column_default, is_identity FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'businesses' AND column_name = 'business_id'
    `);
    if (!rows[0]?.column_default && rows[0]?.is_identity !== 'YES') {
      const next = await trx.raw('SELECT COALESCE(MAX(business_id), 0) + 1 AS id FROM public.businesses');
      values.business_id = next.rows[0].id;
    }
    const [{ business_id: businessId }] = await businesses().insert(values).returning('business_id');
    const [work] = await trx.withSchema('field_app').table('work').insert({
      kind: 'business', name, pillar: 'Job Creation', business_id: businessId,
    }).returning('id');
    const result = await query(trx, siteDetails + ' AND w.id = $2', [staff.subject, work.id]);
    return result.rows[0];
  }, 'create_field_business');
}

// Use the site type and its pillar to register a project and its field-work link.
async function createProject(db, staff, { id, name, description, projectType, lat, lon }) {
  return monitoredTransaction(db, async trx => {
    const types = () => trx.withSchema('public').table('project_type');
    const type = await types().where('project_type_id', projectType).first('project_type_name', 'pillar_id');
    const sharedPillar = type?.pillar_id ? await trx.withSchema('public').table('pillars')
      .where('pillar_id', type.pillar_id).first('pillar_name') : null;
    if (!type || !sharedPillar || sharedPillar.pillar_name.toLowerCase() === 'job creation') return null;
    await trx.raw('LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE');
    const projects = () => trx.withSchema('public').table('projects');
    const existing = await projects().where('field_creation_id', id).first('project_id');
    if (existing) {
      const { rows } = await query(trx, siteDetails + ' AND w.project_id = $2', [staff.subject, existing.project_id]);
      return rows[0] || null;
    }

    const pillar = sharedPillar.pillar_name;
    const values = {
      project_name: name, project_type_id: projectType, pillar_id: type.pillar_id,
      project_description: description || null, is_published: false, field_creation_id: id,
      gps_location: trx.raw('point(?, ?)', [lon, lat]),
    };
    const { rows } = await trx.raw(`
      SELECT column_default, is_identity FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'projects' AND column_name = 'project_id'
    `);
    if (!rows[0]?.column_default && rows[0]?.is_identity !== 'YES') {
      const next = await trx.raw('SELECT COALESCE(MAX(project_id), 0) + 1 AS id FROM public.projects');
      values.project_id = next.rows[0].id;
    }
    const [project] = await projects().insert(values).returning('project_id');
    const [work] = await trx.withSchema('field_app').table('work').insert({
      kind: 'project', name, pillar, description: description || null, project_id: project.project_id,
    }).returning('id');
    const result = await query(trx, siteDetails + ' AND w.id = $2', [staff.subject, work.id]);
    return result.rows[0];
  }, 'create_field_project');
}

const legacyKeys = new Map([
  ['People Served', 'people'], ['School Registrations', 'schoolRegistrations'],
  ['Employee Count', 'employees'], ['Monthly Revenue', 'revenue'],
]);

// Associate the story, each photo, and the corresponding consent records with the shared report.
async function saveFieldContent(trx, payload) {
  const photoIds = Array.isArray(payload.photos) ? payload.photos : [];
  const photos = photoIds.length ? (await query(trx, `
    SELECT p.id::text AS content_id, p.photo_library_id AS photo_id
    FROM field_app.photo p
    WHERE p.revision_id = $1 AND p.id = ANY($2::uuid[]) AND p.photo_library_id IS NOT NULL
  `, [payload.revision, photoIds])).rows : [];
  const contentIds = new Map(photos.map(photo => [photo.content_id, photo.content_id]));
  const contentRows = photos.map(photo => ({
    content_id: photo.content_id, field_record_id: payload.id, photo_id: photo.photo_id, story_text: null,
  }));
  if (typeof payload.story === 'string' && payload.story.trim()) {
    const storyId = payload.storyContentId;
    if (!storyId) throw new Error('Story submission is missing its stable content ID.');
    contentIds.set('story', storyId);
    contentRows.push({ content_id: storyId, field_record_id: payload.id, photo_id: null, story_text: payload.story });
  }
  const retainedContentIds = contentRows.map(content => content.content_id);
  const staleContentQuery = trx.withSchema('public').table('field_content')
    .select('content_id').where('field_record_id', payload.id);
  if (retainedContentIds.length) staleContentQuery.whereNotIn('content_id', retainedContentIds);
  const staleContentIds = (await staleContentQuery).map(content => content.content_id);
  if (staleContentIds.length) {
    await trx.withSchema('public').table('content_consent').whereIn('content_id', staleContentIds).del();
    await trx.withSchema('public').table('field_content').where('field_record_id', payload.id)
      .whereIn('content_id', staleContentIds).del();
  }
  const consentRows = (payload.consents || []).map(consent => {
    const contentId = contentIds.get(consent.content);
    if (!contentId) throw new Error('Consent refers to missing story or photo content.');
    const [first, ...last] = String(consent.subject || '').trim().split(/\s+/);
    return {
      consent_id: consent.id || randomUUID(), content_id: contentId,
      subject_first: consent.subject_first ?? first, subject_last: consent.subject_last ?? last.join(' '),
      guardian_first: consent.guardian ? consent.guardian_first || null : null,
      guardian_last: consent.guardian ? consent.guardian_last || null : null,
      granted_by: consent.grantedBy, is_guardian: consent.guardian,
      granted_at: consent.grantedAt, withdrawn_at: consent.withdrawnAt ?? null,
    };
  });
  if (retainedContentIds.length) {
    const desiredConsentIds = consentRows.map(consent => consent.consent_id);
    const staleConsentQuery = trx.withSchema('public').table('content_consent')
      .whereIn('content_id', retainedContentIds);
    if (desiredConsentIds.length) staleConsentQuery.whereNotIn('consent_id', desiredConsentIds);
    await staleConsentQuery.del();
  }
  if (contentRows.length) {
    await trx.withSchema('public').table('field_content').insert(contentRows).onConflict('content_id').merge();
  }
  if (consentRows.length) {
    await trx.withSchema('public').table('content_consent').insert(consentRows).onConflict('consent_id').merge();
  }
}

// Write the reviewed revision into the shared field report table and update its related data.
async function saveVisit(trx, site, payload, status) {
  const records = () => trx.withSchema('public').table('field_record');
  const existing = await records().where('field_record_id', payload.id).forUpdate().first();
  if (status !== 'approved' && existing?.review_status === 'approved') return;
  const values = {
    field_record_id: payload.id, project_id: site.project_id, business_id: site.business_id,
    recorded_by: site.employee_id,
    hours_contributed: payload.hours, entry_date: payload.date, field_note: payload.note,
    gps_location: trx.raw('point(?, ?)', [payload.lon, payload.lat]),
    review_status: status,
  };
  const definitions = (await getTypes(trx)).find(type => type.id === site.project_type_id)?.metrics || [];
  const metrics = payload.metrics || Object.fromEntries(definitions.flatMap(metric => {
    const value = payload[legacyKeys.get(metric.name)];
    return value == null ? [] : [[metric.id, value]];
  }));
  for (const [name, column] of [['People Served', 'people_served'], ['School Registrations', 'school_registrations'],
    ['Employee Count', 'employee_count'], ['Monthly Revenue', 'monthly_revenue']]) {
    const definition = definitions.find(metric => metric.name === name);
    values[column] = (definition && metrics[definition.id]) ?? payload[legacyKeys.get(name)] ?? null;
  }
  await records().insert(values).onConflict('field_record_id').merge();
  const metricsTable = () => trx.withSchema('public').table('field_record_metric');
  await metricsTable().where('field_record_id', payload.id).del();
  const entries = Object.entries(metrics).map(([metric_id, numeric_value]) => ({
    field_record_id: payload.id, metric_id, numeric_value,
  }));
  if (entries.length) await metricsTable().insert(entries);
  await saveFieldContent(trx, payload);
}

module.exports = { siteDetails, getTypes, getSetup, registerSites, createBusiness, createProject, saveVisit };
