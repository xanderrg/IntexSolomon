// Field API and review endpoints. Accepts report details, uploads each expected photo, and finalizes a revision only after its attachments arrive.

const express = require('express');
const multer = require('multer');
const query = require('./query');
const monitoredTransaction = require('./monitoredTransaction');
const { savePhoto, readPhoto } = require('./photos');
const { siteDetails, getTypes, getSetup, createBusiness, createProject, saveVisit } = require('./sites');

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const inSolomonBounds = (lat, lon) => lat >= -12.7 && lat <= -5 && lon >= 154.5 && lon <= 167.2;
const photoLimit = 512 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: photoLimit, files: 1, fields: 0 } });
const readJpegBody = express.raw({ type: 'image/jpeg', limit: photoLimit, inflate: false });

// Check report IDs, metrics, coordinates, and consent before accepting a revision.
function validate(value) {
  if (!value || !uuid(value.id) || !uuid(value.revision) ||
      (value.base !== null && !uuid(value.base)) || !/^[1-9][0-9]{0,17}$/.test(value.workId) ||
      (value.supersedes !== undefined && (!Array.isArray(value.supersedes) ||
        value.supersedes.length > 100 || !value.supersedes.every(id => uuid(id) && id !== value.revision))) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
      !Number.isFinite(Date.parse(value.date)) || new Date(value.date).toISOString().slice(0, 10) !== value.date ||
      !Number.isFinite(value.lat) || Math.abs(value.lat) > 90 ||
      !Number.isFinite(value.lon) || Math.abs(value.lon) > 180 ||
      !Array.isArray(value.photos) || value.photos.length > 8 || !value.photos.every(uuid) ||
      new Set(value.photos).size !== value.photos.length ||
      typeof value.note !== 'string' || value.note.length > 5000 ||
      typeof value.story !== 'string' || value.story.length > 10000 ||
      !Array.isArray(value.consents) || value.consents.length > 50) return false;

  const dynamic = value.metrics !== undefined;
  if (dynamic && (!value.metrics || typeof value.metrics !== 'object' || Array.isArray(value.metrics) ||
      Object.keys(value.metrics).length > 100 ||
      Object.keys(value.metrics).some(id => !/^[1-9][0-9]{0,18}$/.test(id)) ||
      Object.values(value.metrics).some(amount => !Number.isFinite(amount) || amount < 0 || amount > 1e10))) return false;
  const { people, employees, hours, revenue, schoolRegistrations = null } = value;
  const number = (amount, integer) => amount === null ||
    (Number.isFinite(amount) && amount >= 0 && amount <= 1e10 && (!integer || Number.isInteger(amount)));
  if (!number(people, true) || !number(employees, true) || !number(hours, false) || !number(revenue, false) ||
      !number(schoolRegistrations, true) || (schoolRegistrations !== null && people !== null)) return false;
  if (typeof value.noPeople !== 'boolean' || (value.noPeople && value.consents.length)) return false;
  const content = new Set([...value.photos, ...(value.story ? ['story'] : [])]);
  const exemptions = value.consentExemptContent ?? [];
  if (!Array.isArray(exemptions) || exemptions.length > content.size ||
      new Set(exemptions).size !== exemptions.length || exemptions.some(id => !content.has(id)) ||
      (value.consentVersion === 4 && value.noPeople)) return false;
  const covered = new Set();
  for (const consent of value.consents) {
    const hasName = name => typeof name === 'string' && name.trim() && name.length <= 150;
    if (!consent || !content.has(consent.content) || exemptions.includes(consent.content)) return false;
    const splitNames = consent?.subject_first !== undefined || consent?.subject_last !== undefined;
    if ([2, 3, 4].includes(value.consentVersion)) {
      const giver = consent.minor
        ? [consent.guardian_first, consent.guardian_last]
        : [consent.subject_first, consent.subject_last];
      if (!giver.every(hasName) || giver.map(name => name.trim()).join(' ') !== consent.grantedBy ||
          (value.consentVersion >= 3 && consent.minor && !consent.guardian) ||
          (!consent.minor && (consent.guardian || consent.guardian_first !== undefined ||
            consent.guardian_last !== undefined))) return false;
    } else if (!hasName(consent.grantedBy)) return false;
    if (
        (splitNames ? !hasName(consent.subject_first) || !hasName(consent.subject_last) : !hasName(consent.subject)) ||
        (splitNames && consent.guardian && (!hasName(consent.guardian_first) || !hasName(consent.guardian_last))) ||
        typeof consent.guardian !== 'boolean' || typeof consent.minor !== 'boolean' ||
        consent.granted !== true || typeof consent.grantedAt !== 'string' || !Number.isFinite(Date.parse(consent.grantedAt)) || (consent.minor && consent.content !== 'story' && !consent.guardian)) return false;
    covered.add(consent.content);
  }
  return value.noPeople || [...content].every(item => covered.has(item) || exemptions.includes(item));
}

module.exports = function createRoutes(db, auth) {
  const field = express.Router();
  const admin = express.Router();
  const fieldGuard = auth.attach(field, 'field', '/fieldapp');
  const adminReviewPrefix = '/admin/field-records';
  const adminGuard = auth.attach(admin, 'admin', adminReviewPrefix, { sessionName: 'srca.field-review' });
  const correctOwner = (req, res, next) => {
    if (req.get('x-field-owner') !== req.staff.subject) return res.sendStatus(401);
    next();
  };

  // The shell is safe to cache because it contains no identity, reports, or project data.
  field.get('/', fieldGuard, (req, res) => {
    if (!req.path.endsWith('/') || req.originalUrl.split('?')[0] === '/fieldapp') {
      return res.redirect('/fieldapp/' + new URL(req.originalUrl, 'http://localhost').search);
    }
    res.render('fieldapp/fieldform.ejs');
  });
  field.get('/records/new', (req, res) => res.redirect('/fieldapp/' + new URL(req.originalUrl, 'http://localhost').search));
  field.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, fieldGuard);
  field.get('/api/setup', async (req, res) => {
    try {
      res.json(await getSetup(db, req.staff, req.fieldSessionUntil));
    } catch (error) {
      // Report schema and permission failures without logging the signed-in worker.
      console.error('Field workspace setup failed:', error.code || error.name);
      const databaseSetup = ['42P01', '42703', '42P10', '42501'].includes(error.code);
      res.status(503).json({ error: databaseSetup ? 'field_database_setup' : 'field_workspace_unavailable' });
    }
  });

  field.post('/api/businesses', auth.sameOrigin, correctOwner, async (req, res) => {
    const { id, name, projectType, lat, lon } = req.body || {};
    if (!uuid(id) || typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        typeof projectType !== 'string' || !/^[1-9][0-9]{0,18}$/.test(projectType) ||
        BigInt(projectType) > 9223372036854775807n ||
        !Number.isFinite(lat) || !Number.isFinite(lon) || !inSolomonBounds(lat, lon)) {
      return res.sendStatus(422);
    }
    try {
      const site = await createBusiness(db, req.staff, { id, name: name.trim(), projectType, lat, lon });
      if (!site) return res.sendStatus(409);
      return res.status(201).json(site);
    } catch (error) {
      if (error.code === 'field_business_type_invalid') return res.status(422).json({ error: error.code });
      if (error.code === '23505') return res.status(409).json({ error: 'field_business_conflict' });
      throw error;
    }
  });

  field.post('/api/projects', auth.sameOrigin, correctOwner, async (req, res) => {
    const { id, name, description = '', projectType, lat, lon } = req.body || {};
    if (!uuid(id) || typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        typeof description !== 'string' || description.trim().length > 3000 ||
        typeof projectType !== 'string' || !/^[1-9][0-9]{0,18}$/.test(projectType) ||
        BigInt(projectType) > 9223372036854775807n ||
        !Number.isFinite(lat) || !Number.isFinite(lon) || !inSolomonBounds(lat, lon)) {
      return res.sendStatus(422);
    }
    const site = await createProject(db, req.staff, {
      id, name: name.trim(), description: description.trim(), projectType, lat, lon,
    });
    if (!site) return res.sendStatus(422);
    res.status(201).json(site);
  });

  // Load a previous report on demand so its personal details are not downloaded during setup.
  const ownRecord = `FROM field_app.record r JOIN field_app.revision v ON v.id = r.current_revision
    JOIN field_app.work w ON w.id = r.work_id
    WHERE r.id = $1 AND r.created_by = $2 AND w.active`;
  field.get('/api/edit/:id', async (req, res) => {
    if (!uuid(req.params.id)) return res.sendStatus(404);
    const { rows } = await query(db, 'SELECT v.payload, w.name ' + ownRecord, [req.params.id, req.staff.subject]);
    if (!rows.length) return res.sendStatus(404);
    res.json(rows[0]);
  });
  field.get('/api/edit/:id/photos/:revision/:photo', async (req, res) => {
    const { id, revision, photo } = req.params;
    if (![id, revision, photo].every(uuid)) return res.sendStatus(404);
    const { rows } = await query(db,
      `SELECT p.jpeg, library.s3_file_key FROM field_app.photo p
       LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
       JOIN field_app.revision v ON v.id = p.revision_id
       JOIN field_app.record r ON r.id = v.record_id JOIN field_app.work w ON w.id = r.work_id
       WHERE r.id = $1 AND r.created_by = $2 AND w.active AND v.id = $3 AND p.id = $4`,
      [id, req.staff.subject, revision, photo]
    );
    if (!rows.length) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('jpeg').send(await readPhoto(rows[0]));
  });

  // Retry-safe metadata upload. The reviewer only sees a revision after all its photos arrive.
  field.post('/api/records', auth.sameOrigin, correctOwner, express.json({ limit: '80kb' }), async (req, res) => {
    const record = req.body;
    if (!validate(record)) return res.status(422).json({ error: 'Check the record fields and consent.' });
    const result = await monitoredTransaction(db, async client => {
      // Accept a retry only when the saved revision belongs to this user and its payload matches.
      const existing = await query(client,
        'SELECT record_id, recorded_by, payload = $2::jsonb AS identical FROM field_app.revision WHERE id = $1',
        [record.revision, record]
      );
      if (existing.rowCount) return existing.rows[0].recorded_by === req.staff.subject &&
        existing.rows[0].record_id === record.id && existing.rows[0].identical ? 200 : 409;
      const sites = await query(client, siteDetails + ' AND w.id = $2',
        [req.staff.subject, record.workId]);
      const site = sites.rows[0];
      if (!site) return 403;
      if ((!site.project_id && !site.business_id) || !site.employee_id) return 503;
      // Validate configurable metrics against the selected site type and keep support for older reports with fixed fields.
      if (record.metrics !== undefined) {
        if (record.projectType !== site.site_type_id) return 422;
        if ([record.people, record.schoolRegistrations, record.employees, record.revenue].some(value => value != null)) return 422;
        const definitions = (await getTypes(client)).find(type => type.id === site.project_type_id)?.metrics || [];
        if (Object.entries(record.metrics).some(([id, value]) => {
          const metric = definitions.find(item => item.id === id);
          return !metric || (metric.type === 'integer' && !Number.isInteger(value));
        })) return 422;
      } else {
        const schoolSupport = site.kind === 'project' && site.name.trim().toLowerCase() === 'school fee support';
        if (site.kind !== 'business' && (record.employees !== null || record.revenue !== null)) return 422;
        if (!schoolSupport && record.schoolRegistrations != null) return 422;
        if (schoolSupport && record.schoolRegistrations !== undefined && record.people !== null) return 422;
      }
      if (!record.base) await query(client,
        'INSERT INTO field_app.record (id, work_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [record.id, record.workId, req.staff.subject]
      );
      // Lock the parent record while checking ownership and confirming the edit refers to a completed revision.
      const parent = await query(client, 'SELECT * FROM field_app.record WHERE id = $1 FOR UPDATE', [record.id]);
      const item = parent.rows[0];
      if (!item || String(item.work_id) !== record.workId || item.created_by !== req.staff.subject) return 409;
      if (record.base && !(await query(client,
        'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND status <> $3',
        [record.base, record.id, 'uploading']
      )).rowCount) return 409;
      const written = await query(client,
        `INSERT INTO field_app.revision (id, record_id, base_revision, recorded_by, payload, expected_photos)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
        [record.revision, record.id, record.base, req.staff.subject, record, record.photos]
      );
      if (written.rowCount) return 200;
      // If another upload inserted this revision first, check whether it was the same submission.
      const concurrent = await query(client,
        'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND recorded_by = $3 AND payload = $4::jsonb',
        [record.revision, record.id, req.staff.subject, record]
      );
      return concurrent.rowCount ? 200 : 409;
    }, 'submit_field_record');
    if (result === 503) return res.status(503).json({ error: 'field_link_missing' });
    res.status(result).json({ ok: result === 200 });
  });

  // Continue accepting multipart uploads from field apps cached before this release.
  field.put('/api/revisions/:revision/photos/:photo', auth.sameOrigin, correctOwner, (req, res, next) => {
    const parse = req.is('image/jpeg') ? readJpegBody : upload.single('photo');
    parse(req, res, error => {
      if (!error) return next();
      const tooLarge = error.status === 413 || error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({
        error: tooLarge ? 'field_photo_too_large' : 'field_photo_body_invalid',
      });
    });
  }, async (req, res) => {
    const { revision, photo } = req.params;
    const bytes = req.is('image/jpeg') ? req.body : req.file?.mimetype === 'image/jpeg' ? req.file.buffer : null;
    if (!uuid(revision) || !uuid(photo) || !Buffer.isBuffer(bytes) ||
      !bytes || bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
      return res.sendStatus(422);
    }
    try {
      const saved = await savePhoto(db, { revision, photo, bytes, subject: req.staff.subject });
      return res.sendStatus(saved ? 204 : 409);
    } catch (error) {
      console.error('Field photo storage failed:', error.code || error.name);
      return res.status(503).json({ error: 'field_photo_storage_unavailable' });
    }
  });

  // Lock the parent before promoting a revision. Concurrent edits remain available for review.
  field.post('/api/revisions/:id/complete', auth.sameOrigin, correctOwner, async (req, res) => {
    if (!uuid(req.params.id)) return res.sendStatus(422);
    const result = await monitoredTransaction(db, async client => {
      const result = await query(client,
        `SELECT v.*, r.current_revision FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
         WHERE v.id = $1 AND v.recorded_by = $2 FOR UPDATE OF r, v`, [req.params.id, req.staff.subject]
      );
      const revision = result.rows[0];
      if (!revision) return null;
      // Return the existing result when the phone retries completion after missing the first response.
      if (revision.status !== 'uploading') return revision.status;
      // Leave the revision in uploading state until every expected photo has been stored.
      const count = await query(client, 'SELECT count(*)::int AS count FROM field_app.photo WHERE revision_id = $1', [revision.id]);
      if (count.rows[0].count !== revision.expected_photos.length) return null;
      // An edited outbox item may replace a version that finished uploading before
      // the phone received its receipt. Unrelated concurrent edits still conflict.
      const replacesUnconfirmedUpload = revision.current_revision &&
        revision.payload.supersedes?.includes(revision.current_revision) &&
        (await query(client,
          'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND recorded_by = $3 AND status = $4',
          [revision.current_revision, revision.record_id, revision.recorded_by, 'pending']
        )).rowCount > 0;
      // Queue changes based on the current revision for review. Preserve competing edits as conflicts.
      const status = revision.base_revision === revision.current_revision || replacesUnconfirmedUpload ? 'pending' : 'conflict';
      if (status === 'pending') {
        const site = (await query(client, siteDetails + ' AND w.id = $2',
          [revision.recorded_by, revision.payload.workId])).rows[0];
        if ((!site?.project_id && !site?.business_id) || !site.employee_id) return 'field_link_missing';
        await saveVisit(client, site, revision.payload, 'pending');
        await query(client, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'", [revision.current_revision]);
        await query(client, 'UPDATE field_app.record SET current_revision = $2 WHERE id = $1', [revision.record_id, revision.id]);
      }
      await query(client, 'UPDATE field_app.revision SET status = $2 WHERE id = $1', [revision.id, status]);
      return status;
    }, 'upload_field_photo');
    if (result === 'field_link_missing') return res.status(503).json({ error: result });
    if (!result) return res.sendStatus(409);
    res.json({ status: result });
  });

  // Admin sessions use a separate, shorter cookie and permission check.
  admin.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  admin.get('/', adminGuard, async (req, res) => {
    const { rows } = await query(db,
      `SELECT v.*, w.name, w.pillar, r.current_revision, active_version.payload AS current_payload,
              COALESCE(NULLIF(e.field_display_name, ''),
                NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name
       FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
       JOIN field_app.work w ON w.id = r.work_id JOIN public.employees e ON e.cognito_sub = v.recorded_by
       LEFT JOIN field_app.revision active_version ON active_version.id = r.current_revision
       WHERE v.status IN ('pending','conflict') ORDER BY v.submitted_at LIMIT 100`
    );
    const { rows: metrics } = await query(db, 'SELECT metric_id::text, metric_type_name FROM public.metric_type');
    const metricNames = Object.fromEntries(metrics.map(metric => [metric.metric_id, metric.metric_type_name]));
    res.render('fieldapp/review.ejs', { records: rows, metricNames });
  });
  admin.get('/:revision/photos/:photo', adminGuard, async (req, res) => {
    const { revision, photo } = req.params;
    if (!uuid(revision) || !uuid(photo)) return res.sendStatus(404);
    const { rows } = await query(db, `
      SELECT p.jpeg, library.s3_file_key FROM field_app.photo p
      LEFT JOIN public.photo_library library ON library.photo_id = p.photo_library_id
      WHERE p.revision_id = $1 AND p.id = $2
    `, [revision, photo]);
    if (!rows.length) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('jpeg').send(await readPhoto(rows[0]));
  });
  admin.post('/:id', adminGuard, auth.sameOrigin, express.urlencoded({ extended: false }), async (req, res) => {
    const { action } = req.body;
    if (!uuid(req.params.id) || !['approve', 'reject', 'use_revision'].includes(action)) return res.sendStatus(422);
    const changed = await monitoredTransaction(db, async client => {
      const { rows } = await query(client,
        `SELECT v.*, r.current_revision FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
         WHERE v.id = $1 FOR UPDATE OF r, v`, [req.params.id]
      );
      const version = rows[0];
      if (!version) return false;
      // Promote a selected conflict to the current pending revision so it can be reviewed.
      if (action === 'use_revision' && version.status === 'conflict') {
        await query(client, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'", [version.current_revision]);
        await query(client, "UPDATE field_app.revision SET status = 'pending' WHERE id = $1", [version.id]);
        await query(client, 'UPDATE field_app.record SET current_revision = $2 WHERE id = $1', [version.record_id, version.id]);
        return true;
      }
      if (action === 'approve' && (version.status !== 'pending' || version.current_revision !== version.id)) return false;
      if (!['pending','conflict'].includes(version.status) || action === 'use_revision') return false;
      const status = action === 'approve' ? 'approved' : 'rejected';
      if (version.current_revision === version.id) {
        const site = (await query(client, siteDetails + ' AND w.id = $2',
          [version.recorded_by, version.payload.workId])).rows[0];
        if ((site?.project_id || site?.business_id) && site.employee_id) await saveVisit(client, site, version.payload, status);
        else if (version.payload.metrics !== undefined) return false;
      }
      await query(client, 'UPDATE field_app.revision SET status = $2 WHERE id = $1', [version.id, status]);
      return true;
    }, 'review_field_record');
    if (!changed) return res.sendStatus(409);
    res.redirect(303, '/admin/field-records');
  });
  return { field, admin };
};
