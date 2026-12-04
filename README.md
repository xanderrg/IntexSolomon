# IntexSolomon
Repository made for full stack program designed for Solomon Rise and Care

## Admin site guide

The admin site is where staff review submissions, manage public website content,
and maintain project information. Open `/admin` on the deployed site and sign in
with your assigned account. After sign-in, use the Admin pages menu to move
between sections. Choose **View Public Site** to return to the public website,
or **Sign out** when you are finished.

### Access levels

Your role determines which actions are available:

- **Viewer** can view the admin pages and records.
- **Editor** can update inquiries, review field reports and stories/photos,
  manage projects and businesses, and edit and publish website pages.
- **Admin** can do those tasks and also manage employee accounts, assign
  inquiries, export inquiries, and confirm partner/donor conversions.

Some Field App permissions are separate from the Admin role. An Admin manages
who can submit Field App reports from **Employees**. Project worker assignments
track staffing; they do not control whether a field worker may submit a visit.

### Dashboard

The dashboard opens after sign-in. Its cards link to pending field reports,
open inquiries, and stories/photos awaiting review. Below the cards are two
monitoring summaries:

- **Field App database reliability** shows successful and failed database
  operations from the last seven days and whether failures are below the 5%
  target. If CloudWatch has no data or cannot be reached, the card explains that.
- **Public site visitors** shows a count for the selected period. Choose Today,
  Last 7 days, Last 30 days, or Last 6 months, then select **Apply**. A browser
  counts once on each day it visits; the total for a multi-day period adds those
  daily counts together.

### Inquiries

Open **Inquiries** to follow up on messages submitted through the public site.
Select **View details** on a row to read the message and its activity history.
Editors and Admins can change the status and record a call, email, or other
follow-up with an optional note. Admins can assign an inquiry to an employee,
export the list as CSV, and confirm a Partner/Donor conversion when the contact
should be added to the matching record table.

The status labels mean **New** (not contacted), **Contacted** (waiting for a
reply), **In Conversation** (follow-up is active), **Partner/Donor** (interest
confirmed), and **Closed** (no more follow-up planned).

### Projects & businesses

Open **Projects & businesses** and choose a pillar to browse its project types.
Select **View projects** or **View businesses** beside a type to expand its
locations and approved field-report totals. Editors and Admins can create a
project/business type, a project, or a business. The type controls which metrics
are collected; when creating a project or business, enter its details and choose
its location on the map. These totals use approved reports.

### Field Reports

Use **Field Reports** to review submissions from the Field App. Choose **Pending**,
**Approved**, or **Rejected** to filter the list. Select a report title to expand
its submitted values, notes, photos, and consent information. Editors and Admins
can select **Edit** to correct a report or choose a new status and submit the
change. Review pending or conflicting reports before approving them.

### Stories/Photos

Use **Stories/Photos** to review stories and photos attached to field reports.
Choose a pillar, then select **View details** to inspect the content and its
consent information. Editors and Admins can approve or reject pending items.
Approval requires current consent. Approval makes an item available in the Page
Editor photo/content library; it does not publish the item on the public site by
itself.

### Page Editor

Open **Page Editor** to see the available website pages and their published
versions. Choose **Open Page Editor** for a page. Depending on the page, edit its
text and images in the preview or in the content fields. For an image, choose
**Choose from Photo Library** and select an available photo.

To make a change live, select **Save Draft**, review the draft with **Preview
Draft** when available, then select **Publish Draft**. Saving a draft alone does
not change the public page. For the Home, Our Impact, and Get Involved pages, use
the pencil controls in the preview to edit highlighted text or photos.

### Employees and Tables

Only Admins see **Employees**. Use it to create an employee and send a Cognito
invitation, change an Admin/Editor/Viewer role, review account history, delete an
employee, or grant/remove Field App access. Field App access is a separate
permission from the person's admin role.

**Tables** is a reference that shows which pages use the database tables. It is
not an editor for changing table records.

## Offline field app

The public site stays at `/`. Field staff bookmark `/fieldapp/`, and reviewers visit
`/admin/field-records`. Users need no public navigation link to either workspace.

### Preview without a database or sign-in

Run `npm run preview:field` and open `http://localhost:3001/fieldapp/`. This
loopback-only preview uses sample assignments and keeps reports in the browser.
Use the same URL when reopening offline. Real sign-in, upload, and admin review
require the configuration below.

### Configure PostgreSQL and Cognito

1. Run [field/schema.sql](field/schema.sql), then
   [the metrics migration](field/migrate-field-record-metrics.sql) if it has not
   already been applied, [the field sites migration](field/migrate-field-sites.sql),
   [the project creation migration](field/migrate-project-creation.sql), and
   [the employee field access migration](db/migrations/20261203_employee_field_access.sql), and
   [the field photo storage migration](db/migrations/20261203_field_photo_storage.sql).
2. Create a Cognito user pool and app client with managed login, authorization-code
   grant, PKCE, the `openid` scope, MFA required, and self-registration disabled.
   Enable refresh-token rotation with a short retry grace period and set refresh
   token validity to 90 days. Register the callback URLs on your app origin:
   `/fieldapp/auth/callback`, `/admin/auth/callback`, and
   `/admin/field-records/auth/callback`.
3. Create each user in Cognito and record their immutable `sub` in
   `public.employees.cognito_sub`. In Admin → Employees, enable **Can submit
   field reports** and **Field workspace account active** for field workers.
   Field review uses the employee's `admin` role. In Admin → Projects → Workers, manage project staffing independently
   of who can submit a visit.
4. Set these environment variables and run `npm ci` and `npm start`. Use HTTPS in
   production and supply secrets via your deployment's secret configuration.

Set each project's type and enter site latitude and longitude on the admin
project or business form. Sites with coordinates appear as pins, and all
available sites can be selected from the list. Use **+ New project** or **+ New business** to create a site at an adjustable
pin, starting at your current location when available. The metric inputs come from `project_metrics` and
`metric_type`.

Open `/fieldapp` on the configured origin and choose **Continue with AWS sign-in**.
It uses the same Cognito app client as admin sign-in and returns workers to
`/fieldapp/` after checking field access. Once the new login and report sync work in Aurora,
remove the legacy table with `DROP TABLE field_app.staff;`. Submit a report to queue
it, then select **Sync** under **Saved records**. Sync uses the same
`DATABASE_URL` as the public and admin pages. It saves the report revision and
photo references under `field_app`, stores new JPEGs in the private S3 photo
bucket, and writes their keys to `public.photo_library.s3_file_key`. It writes the visit and metrics to
`public.field_record` and `public.field_record_metric`. Review pending reports at
`/admin/field-records`. Edits to approved reports go through review before
replacing the approved visit.

From the deployed app's environment, run `npm run db:check -- --field` to verify
the connection, required migration columns, and table permissions for report
sync using the application's database account.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string for the app role |
| `APP_ORIGIN` | Exact browser-visible origin, such as `https://srca.example.org` |
| `COGNITO_DOMAIN` | HTTPS origin of the Cognito managed login domain |
| `COGNITO_CLIENT_ID` | Cognito app client ID |
| `COGNITO_CLIENT_SECRET` | App client secret, if configured |
| `SESSION_SECRET` | Random secret of at least 32 characters |
| `NODE_ENV` | Use `production` behind the AWS HTTPS load balancer |
| `PORT` | Defaults to 3000 |

### Public transparency reports

The public report libraries are `/reports/annual`, `/reports/financial`, and
`/reports/governance`. Each lists published rows from the Aurora `reports` table.
Selecting a report opens its PDF in an in-page dialog; closing the dialog returns
the visitor to the same year group. The PDF viewer streams the matching private
S3 object through the app, so visitors never receive AWS credentials or direct
bucket access. The admin report manager is part of `/admin`; Admin and Editor
roles can add, edit, publish, and delete report metadata, while Viewer role
remains read-only.

Before enabling report pages, review and apply
[`db/migrations/20261202_reports.sql`](db/migrations/20261202_reports.sql) in the
Aurora environment and add the `reports` entity and columns to the team's ERD.
Optional demo metadata matching the current table fields is in
[`db/seeds/reports_demo.sql`](db/seeds/reports_demo.sql). Its sample records are
published for viewer testing and use the three `*-reports-sr&c/` object keys.

Set `AWS_REGION` and `REPORTS_S3_BUCKET` in the deployment environment. Give the
application's AWS role `s3:GetObject` access to the report objects. The AWS SDK
uses its default credential chain (prefer the deployment role); do not store
AWS access keys, public S3 URLs, or secrets in Aurora. The `category` column
selects the report library, `report_title` and `report_year` label the report,
`page_id` links the report to a row in `pages.page_id`, and `report` stores only
the S3 object key, for example `annual-reports-sr&c/annual-2025.pdf`. The demo
seed expects existing `pages` rows named either `reports/annual`,
`reports/financial`, `reports/governance` or their display titles, then links the
sample report rows to them by `page_id`. When adding reports in `/admin`, the
selected category resolves to the matching page row automatically; the app does
not create or modify page records.

### Field photo storage

New uploads go to `solomon-website-photos-842422316576-ap-southeast-2-an` in
`ap-southeast-2`. Grant the Elastic Beanstalk instance role `s3:PutObject`
and `s3:GetObject` for these object prefixes:

- `Businesses/field-photos/*`
- `Basic Human Needs/field-photos/*`
- `Education/field-photos/*`

Keep these objects private. Review and edit routes authorize access and
the generic CMS gallery excludes field uploads. Keep `FIELD_PHOTOS_S3_BUCKET`
and `FIELD_PHOTOS_S3_REGION` set to the previous storage location if there are
older uploads under the root `field-photos/` prefix. Existing JPEGs in
PostgreSQL remain readable.

### Public inquiry storage

To enable SES receipts, first apply `db/migrations/20261203_inquiry_email_outbox.sql`
to PostgreSQL. Give the application's database role SELECT, INSERT, and UPDATE
on `public.inquiry_email_outbox` if it does not already own the table. In Elastic
Beanstalk, set `INQUIRY_EMAIL_FROM` to the verified SES sender address. Set
`INQUIRY_EMAIL_REPLY_TO` if replies should go to a different inbox and set
`INQUIRY_EMAIL_REGION` if the identity is outside Sydney (`ap-southeast-2`).
The EC2 instance role needs `ses:SendEmail` for that SES identity.

Submit a test inquiry with an inbox you can check. The receipt worker checks the
outbox every 15 seconds. A populated `sent_at` confirms SES accepted the message.
If a job exhausts its five attempts, check `last_error` and the application logs.

The Get Involved form posts to `/api/inquiries`. Knex saves the contact and
inquiry in one transaction and links the inquiry to its selected pillar and
support type. Before enabling submissions against Aurora:

1. Create the tables from the team's approved Aurora PostgreSQL schema.
2. Give `contact.contact_id` and `inquiries.inquiry_id` generated ID defaults.
3. Seed `pillars.pillar_name` with `Education`, `Basic human needs`, and
   `Job creation`; seed `support_type.support_type` with `Funding`, `Student
   projects`, `Mentoring`, `Expertise`, and `In-kind support` so the junction
   table references can be resolved.
4. Set `DATABASE_URL` for the application role. The route returns unavailable
   until a database URL is configured.

The form maps contact details to `contact`, inquiry details to `inquiries`, and
the selected pillar/support type through `inquiry_pillar` and `inquiry_support`.
The schema file is a reference; the application does not run it automatically.

### Local Aurora connection

1. Copy `.env.example` to `.env` in the project root.
2. Fill in `DATABASE_URL` with the Aurora PostgreSQL writer endpoint, database
   name, and a least-privilege application database user. URL-encode reserved
   characters in the username or password. The example requests TLS.
3. In macOS Terminal, from the project root, load the values, check the
   connection, and start the app:
   `set -a; source .env; set +a; npm run db:check && npm start`
   This loads `.env` into that Terminal session; repeat it in a new session.
4. Do not commit or share `.env`. Git ignores it. For a deployed app, configure
   `DATABASE_URL` in the hosting environment's secret configuration instead.

The app uses the shared Knex instance from `db/connection.js`. Pass that
instance into query helpers, as the inquiry and public content routes do.
The connection check runs `SELECT 1` to verify connectivity and authentication.

The Aurora security group must allow PostgreSQL traffic from the app's security
group. For local development, use an approved VPN or tunnel, or a narrowly
scoped temporary rule for your current IP; do not allow traffic from `0.0.0.0/0`.
The database schema and the required generated ID defaults/reference rows must
already be created before the inquiry form can save records.

Public project and business cards are queried from `projects`, `businesses`,
`pillars`, and the latest approved `field_record` entries. Businesses are shown
only when `is_published` is true. The current schema has no project publication
flag or project description, so project rows are treated as public and the card
uses a placeholder overview until those fields are added or maintained elsewhere.

On Elastic Beanstalk the app assumes one trusted HTTPS-terminating proxy. Limit
direct access to the app instances to the load balancer. Keep the runtime role
separate from the schema owner, restrict database access, and configure periodic
cleanup of expired session rows and orphaned incomplete uploads.

### How it works

- The service worker caches generic EJS shells only. IndexedDB stores the worker's
  project and business names and metric definitions, drafts, consent details, and compressed photos per device.
  Increment the shell cache version when deploying changes to cached files.
- Offline access runs for 45 days after the last successful authorization check.
  The field cookie lasts up to 90 days. The admin cookie lasts eight hours and
  has a separate sign-in. Use a device passcode. The app cannot revoke downloads
  on a device that stays offline or recover storage the browser or user clears.
- After reconnecting, select **Sync now**. The client checks the active account and uploads only its queued
  entries. Open Saved records from the hamburger menu to continue a draft or edit a queued record. Editing moves it back to drafts until it is saved again. Metadata and individual photos use stable IDs. Review starts after
  all photos are received. A retry may resend a photo, but cannot create duplicates.
- The field form shows sites by type on a map, with a list available when the map cannot load. New business creation requires a connection. For conflict testing,
  open `/fieldapp/?edit=RECORD_ID` online to download a submitted report for editing.
  When another version was submitted first, admin review retains both versions.
- To revoke a lost phone's server session, delete its session row. Setting a staff
  member inactive blocks all their sync and review requests. Sign-out locks the
  local view and retains unsynced records for the same staff account.

### Acceptance check on a field phone

Sign in on Wi-Fi and check **Ready offline**. Enable airplane mode, reopen the
bookmark, and save ten reports with photos. Close and reopen the app again.
Reconnect, select **Sync now**, interrupt one upload, then retry. Confirm the administrator sees
ten complete reports without duplicates. Separately, download the same report
to two phones signed into the same field account, edit both offline, and
confirm the later upload appears as a conflict. Expire a field session and
verify the queue survives sign-in and is uploaded only for its original owner.


### Admin-created employee invitations

Apply `db/migrations/20261203_employee_invites.sql` once before deploying the employee invitation page. It adds `employees.emp_email`, restores the employee ID sequence default, and adds case-insensitive uniqueness for usernames and email addresses. Existing account-approval columns remain for compatibility; accounts created by an Admin are active immediately.

Set `COGNITO_USER_POOL_ID` to the pool ID in the Beanstalk environment. Grant the Beanstalk instance role `cognito-idp:AdminCreateUser` and `cognito-idp:AdminDeleteUser` on that user pool. Cognito sends its invitation through the user pool's configured SES email service. Cognito generates the temporary password and requires a password change at first sign-in. The app never stores the password.
