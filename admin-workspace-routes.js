const express = require('express');
const { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDeleteUserCommand } = require('@aws-sdk/client-cognito-identity-provider');
const queryField = require('./field/query');
const { siteDetails, saveVisit } = require('./field/sites');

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
    return render(res, 'admin/dashboard.ejs', { ...base(req, 'dashboard'),
      counts: { pendingReports, openInquiries, pendingStoriesPhotos: pendingContent }, errors,
      showEmployees: role(req) === 'admin' });
  });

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
      const { rows } = await queryField(db, `SELECT v.*, w.name, w.pillar,
        COALESCE(NULLIF(e.field_display_name, ''), NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name,
        r.current_revision, active_version.payload AS current_payload
        FROM field_app.revision v
        JOIN field_app.record r ON r.id = v.record_id JOIN field_app.work w ON w.id = r.work_id
        JOIN public.employees e ON e.cognito_sub = v.recorded_by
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
