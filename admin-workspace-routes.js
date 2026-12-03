const express = require('express');
const queryField = require('./field/query');
const { siteDetails, saveVisit } = require('./field/sites');

const inquiryStatuses = ['New', 'Contacted', 'In Conversation', 'Partner/Donor', 'Closed'];
const validId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

module.exports = function createAdminWorkspace({ db, requireLogin, requireAdminRoles, requireAdminCsrf, csrfToken }) {
  const router = express.Router();
  router.use(requireLogin);
  const role = req => String(req.session?.adminRole || '').toLowerCase();
  const actor = req => String(req.employee?.employee_id || req.session?.employeeId || '');
  const base = (req, activePage) => ({ currentEmployee: req.employee,
    currentRole: role(req).replace(/^./, c => c.toUpperCase()), activePage, csrfToken: csrfToken(req) });
  const render = (res, view, data) => res.render(view, data);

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
    const pendingAccounts = role(req) === 'admin'
      ? await count('accounts', () => db('employees').where('account_status', 'pending').count({ count: '*' }).first()) : 0;
    return render(res, 'admin/dashboard.ejs', { ...base(req, 'dashboard'),
      counts: { pendingReports, openInquiries, pendingStoriesPhotos: pendingContent, pendingAccounts }, errors,
      showUsers: role(req) === 'admin' });
  });

  router.get('/users', requireAdminRoles('admin'), async (req, res) => {
    try {
      const users = await db('employees').select('employee_id', 'emp_username', 'emp_first_name', 'emp_last_name',
        'admin_role', 'emp_note', 'cognito_sub', 'account_status', 'account_approved_at', 'account_approved_by')
        .orderBy('emp_last_name').orderBy('emp_first_name');
      const approverIds = [...new Set(users.map(u => u.account_approved_by).filter(Boolean).map(String))];
      const approvers = approverIds.length ? await db('employees').whereIn('employee_id', approverIds)
        .select('employee_id', 'emp_first_name', 'emp_last_name') : [];
      const approverName = new Map(approvers.map(u => [String(u.employee_id), `${u.emp_first_name} ${u.emp_last_name}`]));
      return render(res, 'admin/users.ejs', { ...base(req, 'users'), users: users.map(u => ({ ...u,
        approvedByName: approverName.get(String(u.account_approved_by)) || '' })),
        pageError: null, pageNotice: req.query.notice === 'saved' ? 'User access changes saved.' : '' });
    } catch (error) {
      console.error('Unable to load admin users:', error.message);
      return res.status(503).render('admin/users.ejs', { ...base(req, 'users'), users: [], pageNotice: '',
        pageError: 'Apply the admin access migration, then reload this page.' });
    }
  });
  router.get('/users/:id/history', requireAdminRoles('admin'), async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const rows = await db('employee_access_audit as a').leftJoin('employees as actor', 'actor.employee_id', 'a.actor_employee_id')
        .where('a.employee_id', req.params.id).select('a.event_type', 'a.old_role', 'a.new_role', 'a.created_at',
          'actor.emp_first_name as actor_first_name', 'actor.emp_last_name as actor_last_name').orderBy('a.created_at', 'desc');
      return res.json(rows);
    } catch (error) { console.error('Unable to load user access history:', error.message); return res.status(503).json({ error: 'User history is unavailable until the migration is applied.' }); }
  });
  router.post('/users/:id/approve', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(404);
    try {
      const changed = await db.transaction(async trx => {
        const user = await trx('employees').where({ employee_id: req.params.id }).forUpdate().first();
        if (!user || user.account_status !== 'pending') return false;
        const initialRole = user.admin_role || 'Viewer';
        await trx('employees').where({ employee_id: req.params.id }).update({ account_status: 'approved',
          admin_role: initialRole, account_approved_by: actor(req), account_approved_at: trx.fn.now() });
        await trx('employee_access_audit').insert({ employee_id: req.params.id, actor_employee_id: actor(req),
          event_type: 'account_approved', old_role: initialRole, new_role: initialRole });
        return true;
      });
      return res.redirect(303, `/admin/users?notice=${changed ? 'saved' : 'unchanged'}`);
    } catch (error) { console.error('Unable to approve employee account:', error.message); return res.status(503).send('Unable to approve the account. Check the admin access migration.'); }
  });
  router.post('/users/:id/role', requireAdminRoles('admin'), requireAdminCsrf, async (req, res) => {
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
      return res.redirect(303, '/admin/users?notice=saved');
    } catch (error) { console.error('Unable to update employee role:', error.message); return res.status(503).send('Unable to update the role. Check the admin access migration.'); }
  });

  router.get('/inquiries', async (req, res) => {
    try {
      const inquiries = await db('inquiries as i').leftJoin('inquiry_contact as ic', 'ic.inquiry_id', 'i.inquiry_id')
        .leftJoin('contact as c', 'c.contact_id', 'ic.contact_id')
        .select('i.inquiry_id', 'i.inquiry_type', 'i.status', 'i.inquiry_message', 'i.country', 'i.university', 'i.program',
          'i.organization', 'i.created_at', 'c.contact_first_name', 'c.contact_last_name', 'c.email')
        .orderBy('i.inquiry_id', 'desc');
      return render(res, 'admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries, statuses: inquiryStatuses, pageError: null });
    } catch (error) {
      console.error('Unable to load inquiries:', error.message);
      return res.status(503).render('admin/inquiries.ejs', { ...base(req, 'inquiries'), inquiries: [], statuses: inquiryStatuses, pageError: 'The inquiry tables could not be loaded.' });
    }
  });
  router.post('/inquiries/:id/status', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    if (!validId(req.params.id) || !inquiryStatuses.includes(req.body?.status)) return res.sendStatus(422);
    try { await db('inquiries').where({ inquiry_id: req.params.id }).update({ status: req.body.status, updated_at: db.fn.now() }); return res.redirect(303, '/admin/inquiries'); }
    catch (error) { console.error('Unable to update inquiry status:', error.message); return res.status(503).send('Unable to update the inquiry status.'); }
  });

  router.get('/field-reports', async (req, res) => {
    try {
      const { rows } = await queryField(db, `SELECT v.*, w.name, w.pillar, s.display_name, r.current_revision,
        active_version.payload AS current_payload FROM field_app.revision v
        JOIN field_app.record r ON r.id = v.record_id JOIN field_app.work w ON w.id = r.work_id
        JOIN field_app.staff s ON s.subject = v.recorded_by
        LEFT JOIN field_app.revision active_version ON active_version.id = r.current_revision
        WHERE v.status IN ('pending','conflict')
           OR (v.status IN ('approved','rejected') AND r.current_revision = v.id)
        ORDER BY v.submitted_at DESC LIMIT 200`);
      return render(res, 'admin/field-reports.ejs', { ...base(req, 'field-reports'), reports: rows, canReview: ['admin', 'editor'].includes(role(req)), pageError: null });
    } catch (error) {
      console.error('Unable to load field reports:', error.message);
      return res.status(503).render('admin/field-reports.ejs', { ...base(req, 'field-reports'), reports: [], canReview: ['admin', 'editor'].includes(role(req)), pageError: 'The field review queue could not be loaded.' });
    }
  });
  router.post('/field-reports/:id/review', requireAdminRoles('admin', 'editor'), requireAdminCsrf, async (req, res) => {
    const action = req.body?.action;
    if (!validUuid(req.params.id) || !['approve', 'reject', 'use_revision'].includes(action)) return res.sendStatus(422);
    try {
      const changed = await db.transaction(async trx => {
        const { rows } = await queryField(trx, `SELECT v.*, r.current_revision FROM field_app.revision v
          JOIN field_app.record r ON r.id = v.record_id WHERE v.id = $1 FOR UPDATE OF r, v`, [req.params.id]);
        const version = rows[0];
        if (!version) return false;
        if (action === 'use_revision' && version.status === 'conflict') {
          await queryField(trx, "UPDATE field_app.revision SET status = 'superseded' WHERE id = $1 AND status = 'pending'", [version.current_revision]);
          await queryField(trx, "UPDATE field_app.revision SET status = 'pending' WHERE id = $1", [version.id]);
          await queryField(trx, 'UPDATE field_app.record SET current_revision = $2 WHERE id = $1', [version.record_id, version.id]);
          return true;
        }
        if (action === 'approve' && (version.status !== 'pending' || version.current_revision !== version.id)) return false;
        if (!['pending', 'conflict'].includes(version.status) || action === 'use_revision') return false;
        const status = action === 'approve' ? 'approved' : 'rejected';
        if (version.current_revision === version.id) {
          const site = (await queryField(trx, siteDetails + ' AND w.id = $2', [version.recorded_by, version.payload.workId])).rows[0];
          if ((site?.project_id || site?.business_id) && site.employee_id) {
            await saveVisit(trx, site, version.payload, status);
            await trx('field_record').where({ field_record_id: version.record_id }).update({ reviewed_by: actor(req), reviewed_at: trx.fn.now() });
          } else if (version.payload.metrics !== undefined) return false;
        }
        await queryField(trx, 'UPDATE field_app.revision SET status = $2 WHERE id = $1', [version.id, status]);
        return true;
      });
      if (!changed) return res.status(409).send('This report has already been reviewed or cannot be approved. Refresh the list.');
      return res.redirect(303, '/admin/field-reports');
    } catch (error) { console.error('Unable to review field report:', error.message); return res.status(503).send('Unable to review this report. Check the field database schema.'); }
  });

  router.get('/stories-photos', async (req, res) => {
    try {
      const assets = await db('field_content as fc').leftJoin('photo_library as pl', 'pl.photo_id', 'fc.photo_id')
        .leftJoin('content_consent as cc', 'cc.content_id', 'fc.content_id')
        .select('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', 'fc.approval_status', 'fc.approved_at')
        .count({ consent_count: 'cc.consent_id' }).count({ withdrawn_count: 'cc.withdrawn_at' })
        .min({ consent_granted_at: 'cc.granted_at' })
        .select(db.raw("string_agg(DISTINCT concat_ws(' ', cc.subject_first, cc.subject_last), ', ') AS consent_people"))
        .select(db.raw("string_agg(DISTINCT cc.granted_by, ', ') AS consent_grantors"))
        .groupBy('fc.content_id', 'fc.field_record_id', 'fc.story_text', 'fc.photo_id', 'pl.s3_file_key', 'fc.approval_status', 'fc.approved_at')
        .orderByRaw("CASE WHEN fc.approval_status = 'pending' THEN 0 ELSE 1 END").orderBy('fc.content_id', 'desc');
      return render(res, 'admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets, canReview: ['admin', 'editor'].includes(role(req)), pageError: null });
    } catch (error) {
      console.error('Unable to load stories and photos:', error.message);
      return res.status(503).render('admin/stories-photos.ejs', { ...base(req, 'stories-photos'), assets: [], canReview: ['admin', 'editor'].includes(role(req)), pageError: 'Apply the admin workspace migration and confirm the content/consent tables are present.' });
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
      return res.redirect(303, '/admin/stories-photos');
    } catch (error) { console.error('Unable to review story or photo:', error.message); return res.status(503).send('Unable to update this item. Apply the admin workspace migration first.'); }
  });
  return router;
};
