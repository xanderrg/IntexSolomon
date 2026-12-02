const express = require('express');
const multer = require('multer');

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const types = ['visit', 'people_served', 'business_metrics', 'story'];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 512 * 1024, files: 1, fields: 0 } });

function validate(value) {
  if (!value || !uuid(value.id) || !uuid(value.revision) ||
      (value.base !== null && !uuid(value.base)) || !/^[1-9][0-9]{0,17}$/.test(value.workId) ||
      (value.supersedes !== undefined && (!Array.isArray(value.supersedes) ||
        value.supersedes.length > 100 || !value.supersedes.every(id => uuid(id) && id !== value.revision))) ||
      !types.includes(value.entryType) || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
      !Number.isFinite(Date.parse(value.date)) || new Date(value.date).toISOString().slice(0, 10) !== value.date ||
      !Number.isFinite(value.lat) || Math.abs(value.lat) > 90 ||
      !Number.isFinite(value.lon) || Math.abs(value.lon) > 180 ||
      !Array.isArray(value.photos) || value.photos.length > 8 || !value.photos.every(uuid) ||
      new Set(value.photos).size !== value.photos.length ||
      typeof value.note !== 'string' || value.note.length > 5000 ||
      typeof value.story !== 'string' || value.story.length > 10000 ||
      (value.entryType === 'story') !== Boolean(value.story.trim()) ||
      !Array.isArray(value.consents) || value.consents.length > 50) return false;

  const { people, employees, hours, revenue, schoolRegistrations = null } = value;
  const number = (amount, integer) => amount === null ||
    (Number.isFinite(amount) && amount >= 0 && amount <= 1e10 && (!integer || Number.isInteger(amount)));
  if (!number(people, true) || !number(employees, true) || !number(hours, false) || !number(revenue, false) ||
      !number(schoolRegistrations, true) || (schoolRegistrations !== null && people !== null) ||
      (value.entryType === 'people_served' && people === null && schoolRegistrations === null) ||
      (value.entryType === 'business_metrics' && employees === null && hours === null && revenue === null) ||
      (value.entryType === 'story' && [people, schoolRegistrations, employees, hours, revenue].some(metric => metric !== null))) return false;
  if (typeof value.noPeople !== 'boolean' || (value.noPeople && value.consents.length)) return false;
  const content = new Set([...value.photos, ...(value.story ? ['story'] : [])]);
  const covered = new Set();
  for (const consent of value.consents) {
    const hasName = name => typeof name === 'string' && name.trim() && name.length <= 150;
    const splitNames = consent?.subject_first !== undefined || consent?.subject_last !== undefined;
    if (!consent || !content.has(consent.content) || !hasName(consent.grantedBy) ||
        (splitNames ? !hasName(consent.subject_first) || !hasName(consent.subject_last) : !hasName(consent.subject)) ||
        (splitNames && consent.guardian && (!hasName(consent.guardian_first) || !hasName(consent.guardian_last))) ||
        typeof consent.guardian !== 'boolean' || typeof consent.minor !== 'boolean' ||
        consent.granted !== true || typeof consent.grantedAt !== 'string' || !Number.isFinite(Date.parse(consent.grantedAt)) || (consent.minor && consent.content !== 'story' && !consent.guardian)) return false;
    covered.add(consent.content);
  }
  return value.noPeople || [...content].every(item => covered.has(item));
}

async function transaction(db, operation) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = function createRoutes(db, auth) {
  const field = express.Router();
  const admin = express.Router();
  const fieldGuard = auth.attach(field, 'field', '/fieldapp');
  const adminGuard = auth.attach(admin, 'admin', '/admin');
  const correctOwner = (req, res, next) => {
    if (req.get('x-field-owner') !== req.staff.subject) return res.sendStatus(401);
    next();
  };

  // The shell is safe to cache because it contains no identity, reports, or project data.
  field.get('/', (req, res) => res.render('fieldapp/fieldform'));
  field.get('/records/new', (req, res) => res.redirect('/fieldapp/' + new URL(req.originalUrl, 'http://localhost').search));
  field.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, fieldGuard);
  field.get('/api/setup', async (req, res) => {
    const { rows } = await db.query(
      `SELECT w.id::text, w.kind, w.name
       FROM field_app.work w JOIN field_app.assignment a ON a.work_id = w.id
       WHERE a.subject = $1 AND w.active ORDER BY w.kind, w.name`, [req.staff.subject]
    );
    res.json({ owner: req.staff.subject, name: req.staff.display_name, works: rows,
      readyUntil: Date.now() + 45 * 86400000 });
  });

  // Load a previous report on demand so its personal details are not downloaded during setup.
  const ownRecord = `FROM field_app.record r JOIN field_app.revision v ON v.id = r.current_revision
    JOIN field_app.work w ON w.id = r.work_id JOIN field_app.assignment a ON a.work_id = w.id
    WHERE r.id = $1 AND a.subject = $2 AND r.created_by = $2 AND w.active`;
  field.get('/api/edit/:id', async (req, res) => {
    if (!uuid(req.params.id)) return res.sendStatus(404);
    const { rows } = await db.query('SELECT v.payload, w.name ' + ownRecord, [req.params.id, req.staff.subject]);
    if (!rows.length) return res.sendStatus(404);
    res.json(rows[0]);
  });
  field.get('/api/edit/:id/photos/:revision/:photo', async (req, res) => {
    const { id, revision, photo } = req.params;
    if (![id, revision, photo].every(uuid)) return res.sendStatus(404);
    const { rows } = await db.query(
      `SELECT p.jpeg FROM field_app.photo p JOIN field_app.revision v ON v.id = p.revision_id
       JOIN field_app.record r ON r.id = v.record_id JOIN field_app.work w ON w.id = r.work_id
       JOIN field_app.assignment a ON a.work_id = w.id
       WHERE r.id = $1 AND a.subject = $2 AND r.created_by = $2 AND w.active AND v.id = $3 AND p.id = $4`,
      [id, req.staff.subject, revision, photo]
    );
    if (!rows.length) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('jpeg').send(rows[0].jpeg);
  });

  // Retry-safe metadata upload. The reviewer only sees a revision after all its photos arrive.
  field.post('/api/records', auth.sameOrigin, correctOwner, express.json({ limit: '80kb' }), async (req, res) => {
    const record = req.body;
    if (!validate(record)) return res.status(422).json({ error: 'Check the record fields and consent.' });
    const result = await transaction(db, async client => {
      const existing = await client.query(
        'SELECT record_id, recorded_by, payload = $2::jsonb AS identical FROM field_app.revision WHERE id = $1',
        [record.revision, record]
      );
      if (existing.rowCount) return existing.rows[0].recorded_by === req.staff.subject &&
        existing.rows[0].record_id === record.id && existing.rows[0].identical ? 200 : 409;
      const assigned = await client.query(
        `SELECT w.kind, w.name FROM field_app.work w JOIN field_app.assignment a ON a.work_id = w.id
         WHERE w.id = $1 AND a.subject = $2 AND w.active`, [record.workId, req.staff.subject]
      );
      if (!assigned.rowCount) return 403;
      const { kind, name } = assigned.rows[0];
      const schoolSupport = kind === 'project' && name.trim().toLowerCase() === 'school fee support';
      if (kind !== 'business' && (record.entryType === 'business_metrics' || record.employees !== null || record.revenue !== null)) return 422;
      if (!schoolSupport && record.schoolRegistrations != null) return 422;
      if (schoolSupport && record.schoolRegistrations !== undefined && record.people !== null) return 422;
      if (!record.base) await client.query(
        'INSERT INTO field_app.record (id, work_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [record.id, record.workId, req.staff.subject]
      );
      const parent = await client.query('SELECT * FROM field_app.record WHERE id = $1 FOR UPDATE', [record.id]);
      const item = parent.rows[0];
      if (!item || String(item.work_id) !== record.workId || item.created_by !== req.staff.subject) return 409;
      if (record.base && !(await client.query(
        'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND status <> $3',
        [record.base, record.id, 'uploading']
      )).rowCount) return 409;
      const written = await client.query(
        `INSERT INTO field_app.revision (id, record_id, base_revision, recorded_by, payload, expected_photos)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
        [record.revision, record.id, record.base, req.staff.subject, record, record.photos]
      );
      if (written.rowCount) return 200;
      const concurrent = await client.query(
        'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND recorded_by = $3 AND payload = $4::jsonb',
        [record.revision, record.id, req.staff.subject, record]
      );
      return concurrent.rowCount ? 200 : 409;
    });
    res.status(result).json({ ok: result === 200 });
  });

  field.put('/api/revisions/:revision/photos/:photo', auth.sameOrigin, correctOwner, upload.single('photo'), async (req, res) => {
    const { revision, photo } = req.params;
    const bytes = req.file?.buffer;
    if (!uuid(revision) || !uuid(photo) || req.file?.mimetype !== 'image/jpeg' ||
      !bytes || bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
      return res.sendStatus(422);
    }
    const { rowCount } = await db.query(
      `INSERT INTO field_app.photo (revision_id, id, jpeg)
       SELECT id, $2, $3 FROM field_app.revision WHERE id = $1 AND $2 = ANY(expected_photos) AND recorded_by = $4
       ON CONFLICT (revision_id, id) DO UPDATE SET jpeg = field_app.photo.jpeg
       WHERE field_app.photo.jpeg = EXCLUDED.jpeg RETURNING id`, [revision, photo, bytes, req.staff.subject]
    );
    res.sendStatus(rowCount ? 204 : 409);
  });

  // Lock the parent before promoting a revision. Concurrent edits remain available for review.
  field.post('/api/revisions/:id/complete', auth.sameOrigin, correctOwner, async (req, res) => {
    if (!uuid(req.params.id)) return res.sendStatus(422);
    const result = await transaction(db, async client => {
      const result = await client.query(
        `SELECT v.*, r.current_revision FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
         WHERE v.id = $1 AND v.recorded_by = $2 FOR UPDATE OF r, v`, [req.params.id, req.staff.subject]
      );
      const revision = result.rows[0];
      if (!revision) return null;
      if (revision.status !== 'uploading') return revision.status;
      const count = await client.query('SELECT count(*)::int AS count FROM field_app.photo WHERE revision_id = $1', [revision.id]);
      if (count.rows[0].count !== revision.expected_photos.length) return null;
      // An edited outbox item may replace a version that finished uploading before
      // the phone received its receipt. Unrelated concurrent edits still conflict.
      const replacesUnconfirmedUpload = revision.current_revision &&
        revision.payload.supersedes?.includes(revision.current_revision) &&
        (await client.query(
          'SELECT 1 FROM field_app.revision WHERE id = $1 AND record_id = $2 AND recorded_by = $3 AND status = $4',
          [revision.current_revision, revision.record_id, revision.recorded_by, 'pending']
        )).rowCount > 0;
      const status = revision.base_revision === revision.current_revision || replacesUnconfirmedUpload ? 'pending' : 'conflict';
      if (status === 'pending') {
        await client.query("UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'", [revision.current_revision]);
        await client.query('UPDATE field_app.record SET current_revision = $2 WHERE id = $1', [revision.record_id, revision.id]);
      }
      await client.query('UPDATE field_app.revision SET status = $2 WHERE id = $1', [revision.id, status]);
      return status;
    });
    if (!result) return res.sendStatus(409);
    res.json({ status: result });
  });

  // Admin sessions use a separate, shorter cookie and permission check.
  admin.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  admin.get('/', adminGuard, (req, res) => res.redirect('/admin/field-records'));
  admin.get('/field-records', adminGuard, async (req, res) => {
    const { rows } = await db.query(
      `SELECT v.*, w.name, w.pillar, s.display_name, r.current_revision, active_version.payload AS current_payload
       FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
       JOIN field_app.work w ON w.id = r.work_id JOIN field_app.staff s ON s.subject = v.recorded_by
       LEFT JOIN field_app.revision active_version ON active_version.id = r.current_revision
       WHERE v.status IN ('pending','conflict') ORDER BY v.submitted_at LIMIT 100`
    );
    res.render('fieldapp/review', { records: rows });
  });
  admin.get('/field-records/:revision/photos/:photo', adminGuard, async (req, res) => {
    const { revision, photo } = req.params;
    if (!uuid(revision) || !uuid(photo)) return res.sendStatus(404);
    const { rows } = await db.query('SELECT jpeg FROM field_app.photo WHERE revision_id = $1 AND id = $2', [revision, photo]);
    if (!rows.length) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').type('jpeg').send(rows[0].jpeg);
  });
  admin.post('/field-records/:id', adminGuard, auth.sameOrigin, express.urlencoded({ extended: false }), async (req, res) => {
    const { action } = req.body;
    if (!uuid(req.params.id) || !['approve', 'reject', 'use_revision'].includes(action)) return res.sendStatus(422);
    const changed = await transaction(db, async client => {
      const { rows } = await client.query(
        `SELECT v.*, r.current_revision FROM field_app.revision v JOIN field_app.record r ON r.id = v.record_id
         WHERE v.id = $1 FOR UPDATE OF r, v`, [req.params.id]
      );
      const version = rows[0];
      if (!version) return false;
      if (action === 'use_revision' && version.status === 'conflict') {
        await client.query("UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'", [version.current_revision]);
        await client.query("UPDATE field_app.revision SET status = 'pending' WHERE id = $1", [version.id]);
        await client.query('UPDATE field_app.record SET current_revision = $2 WHERE id = $1', [version.record_id, version.id]);
        return true;
      }
      if (action === 'approve' && (version.status !== 'pending' || version.current_revision !== version.id)) return false;
      if (!['pending','conflict'].includes(version.status) || action === 'use_revision') return false;
      await client.query('UPDATE field_app.revision SET status = $2 WHERE id = $1',
        [version.id, action === 'approve' ? 'approved' : 'rejected']);
      return true;
    });
    if (!changed) return res.sendStatus(409);
    res.redirect(303, '/admin/field-records');
  });
  return { field, admin };
};
