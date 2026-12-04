# IntexSolomon
Repository made for full stack program designed for Solomon Rise and Care

## Site overview and local startup

This repository contains the Solomon Rise & Care public website, admin
workspace, and offline Field App. The server uses Node.js, Express, EJS, and
Knex with PostgreSQL. The deployed app runs on AWS Elastic Beanstalk, with
PostgreSQL on AWS RDS/Aurora. Cognito handles sign-in; S3 stores private reports
and photos; CloudWatch provides operational logs and dashboard metrics.

Public pages and tools:

- `/` — Home and About.
- `/our_impact` — published impact content, projects, businesses, and approved
  Field App results.
- `/get_involved` — public inquiries and university project proposals.
- `/reports/annual`, `/reports/financial`, and `/reports/governance` — published
  transparency reports.

Staff tools use separate entry points: `/admin` for the admin workspace,
`/fieldapp/` for Field App submissions, and `/admin/field-records` for the
Field App's Cognito-protected review interface. The Field App is not linked in
the public site navigation.

To start the server locally, install dependencies with `npm ci`, copy
`.env.example` to `.env`, fill in the values needed for the features you want
to use, then run `npm start` and open `http://localhost:3000`. The app loads
`.env` automatically. `DATABASE_URL` is needed for persistent database-backed
features. Cognito sign-in requires `APP_ORIGIN`, `COGNITO_DOMAIN`,
`COGNITO_CLIENT_ID`, and a `SESSION_SECRET` of at least 32 characters. Use a
stable secret and HTTPS in production. Do not commit `.env` or put AWS access
keys in it.

Core settings:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string for persistent site features. |
| `APP_ORIGIN` | Exact browser-visible site origin, such as `https://srca.example.org`; use `http://localhost:3000` for local Cognito callbacks. |
| `COGNITO_DOMAIN` | HTTPS Cognito managed-login domain. |
| `COGNITO_CLIENT_ID` | Cognito app client used by Admin and Field App sign-in. |
| `COGNITO_CLIENT_SECRET` | Optional app client secret, if the client is configured to use one. |
| `SESSION_SECRET` | Random secret of at least 32 characters; required for Field App sign-in and must remain stable in production. |
| `NODE_ENV` | Set to `production` for the deployed HTTPS app. |
| `PORT` | HTTP port; defaults to `3000` (`3001` for the standalone Field App preview). |
| `AWS_REGION` | AWS service region; use `ap-southeast-2` for the current deployment. |

Feature-specific storage, email, Cognito invitation, and CloudWatch settings are
described in the sections below. Add the values needed by your deployment to
`.env` locally or to the Elastic Beanstalk environment configuration.

The local Field App preview is available separately with `npm run preview:field`
at `http://localhost:3001/fieldapp/`; it uses sample data and does not test
database sync, Cognito, or AWS uploads. Local database access may not be
available in every development environment. Use an already approved connection
path or mocks for local work; do not loosen RDS security groups to enable local
access.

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
  create project/business types and sites, and edit and publish website pages.
- **Admin** can do those tasks and also manage employee accounts, assign
  inquiries, export inquiries, and confirm partner/donor conversions.

Some Field App permissions are separate from the Admin role. An Admin manages
who can submit Field App reports from **Employees**. Project worker assignments
track staffing; they do not control whether a field worker may submit a visit.

For the first Admin sign-in, provision the Cognito user and a matching
`public.employees` row with that user's Cognito `sub`, an `Admin` role, and an
approved account status. After the first Admin can sign in, use **Employees**
to create and invite other accounts.

### Dashboard

The dashboard opens after sign-in. Its cards link to pending field reports,
open inquiries, and stories/photos awaiting review. Below the cards are two
monitoring summaries:

- **Field App database reliability** shows successful and failed database
  operations from the last seven days and whether failures are below the 5%
  target. Collection begins after monitoring is deployed; the app does not
  backfill earlier operations. If CloudWatch has no data or cannot be reached,
  the card explains that.
- **Public site visitors** shows a count for the selected period. Choose Today,
  Last 7 days, Last 30 days, or Last 6 months, then select **Apply**. A browser
  cookie counts once per UTC day; the same person may count more than once when
  using different browsers or devices, or after clearing cookies. The total for
  a multi-day period adds daily counts together. Tracking does not backfill
  visits from before it was deployed.

The database reliability card reads the configured Elastic Beanstalk stdout log
group. The public visitor card reads and writes the `SRCA/PublicSite` CloudWatch
metric namespace. For the database card, set `FIELD_DB_LOG_GROUP` to the correct
log group and grant the app's AWS role the matching CloudWatch Logs query
permissions. The visitor metric also needs `cloudwatch:PutMetricData` for the
`SRCA/PublicSite` namespace and `cloudwatch:GetMetricData`. The app uses its AWS
role/default credential chain; do not add long-lived AWS keys to `.env`.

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
its location on the map. These totals use approved reports. Project worker
assignments are separate from Field App access; the worker-assignment page is
not linked from the current Projects & businesses menu.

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
Approval requires current consent. Approved items appear in the Website Pages
approved-content gallery, but approval alone does not publish them. The Page
Editor's photo picker uses images registered in `public.photo_library`.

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
   `public.employees.cognito_sub`. In **Admin → Employees**, use **Grant** in
   the Field access column for workers who may submit reports. Granting access
   enables the field account; **Remove** revokes Field App access. Field review
   uses the employee's `admin` role. Project staffing assignments are separate
   from permission to submit a visit.
4. Set these environment variables and run `npm ci` and `npm start`. Use HTTPS in
   production and supply secrets via your deployment's secret configuration.

Set each project's type and enter site latitude and longitude on the admin
project or business form. Sites with coordinates appear as pins, and all
available sites can be selected from the list. Use **+ New project** or **+ New business** to create a site at an adjustable
pin, starting at your current location when available. The metric inputs come from `project_metrics` and
`metric_type`.

Open `/fieldapp` on the configured origin and choose **Continue with AWS sign-in**.
It uses the same Cognito app client as admin sign-in and returns workers to
`/fieldapp/` after checking field access. Submit a report to queue it, then select
**Sync** under **Saved records**. The employee migration intentionally keeps the
legacy `field_app.staff` table during rollout; do not remove it until the new
login and sync have been verified and database cleanup is approved. Sync uses the same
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
bucket access. Only rows with `is_published = true` appear publicly. The current
Admin navigation's **Tables** page is a read-only map and does not expose report
editing controls; use the approved report data-management workflow for your
deployment to add, update, or publish report metadata.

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
sample report rows to them by `page_id`. Report rows must reference the matching
`pages` row; the application does not create or modify page records.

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

To enable SES receipts, first apply
`db/migrations/20261203_inquiry_email_outbox.sql` to PostgreSQL. Apply
`db/migrations/20261203_public_form_rate_limits.sql` as well so inquiry and
proposal submissions have the timestamp fields used by rate limits. Give the
application's database role SELECT, INSERT, and UPDATE on
`public.inquiry_email_outbox` if it does not already own the table. In Elastic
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

### Database connection and schema

1. Copy `.env.example` to `.env` in the project root.
2. Fill in `DATABASE_URL` with the Aurora PostgreSQL writer endpoint, database
   name, and a least-privilege application database user. URL-encode reserved
   characters in the username or password. The example requests TLS.
3. Install dependencies with `npm ci`. If this machine already has an approved
   network path to Aurora, run `npm run db:check` to verify the connection. If it
   does not, do not change RDS networking; run the check from the deployed app
   environment instead. The app and connection check load `.env` automatically.
4. Do not commit or share `.env`. Git ignores it. For a deployed app, configure
   `DATABASE_URL` in the hosting environment's secret configuration instead.

The app uses the shared Knex instance from `db/connection.js`. Pass that
instance into query helpers, as the inquiry and public content routes do.
The connection check runs `SELECT 1` to verify connectivity and authentication.
The application does not apply SQL schema changes automatically. Review and
apply each feature's migration once against the approved schema, in the order
described by the migration comments. Take a database backup before schema
changes; do not run rollback scripts or commented cleanup statements as part of
normal deployment.

The Admin workspace also depends on additive migrations for its review and
workflow features, including [`admin_workspace`](db/migrations/20261203_admin_workspace.sql),
[`admin_catalogs`](db/migrations/20261203_admin_catalogs.sql),
[`inquiry_workflow`](db/migrations/20261203_inquiry_workflow.sql),
[`donor_partner_contacts`](db/migrations/20261203_donor_partner_contacts.sql),
and [`admin_export_audit`](db/migrations/20261203_admin_export_audit.sql).
Employee invitations and Field App access additionally use
[`employee_invites`](db/migrations/20261203_employee_invites.sql) and
[`employee_field_access`](db/migrations/20261203_employee_field_access.sql).

The Aurora security group must allow PostgreSQL traffic from the app's security
group. Do not change RDS networking or security groups to enable local access.
Use only an already approved connection path; otherwise, use mocks for local
development and run database checks from the deployed application environment.
The database schema and the required generated ID defaults/reference rows must
already be created before the inquiry form can save records.

### Public university project proposals

The Get Involved page accepts one PDF, DOC, or DOCX proposal document up to
10 MB for an open university opportunity. Proposal metadata is saved in
PostgreSQL and the uploaded document is stored privately in S3. Set
`UNIVERSITY_PROPOSALS_S3_BUCKET` and, if needed,
`UNIVERSITY_PROPOSALS_S3_REGION`; otherwise the app uses its configured default
bucket and `ap-southeast-2`. The Elastic Beanstalk role needs `s3:PutObject` and
`s3:DeleteObject` for `university-proposals/*`. Keep this bucket private. The
underlying `university_projects`, `university_project_proposal`, contact, and
junction tables must exist with the columns used by the app before submissions
are enabled. Review and apply the relevant migrations once against the approved
Aurora schema: [`university_project_fields`](db/migrations/20261203_university_project_fields.sql),
[`university_proposal_identity`](db/migrations/20261203_university_proposal_identity.sql),
[`university_proposal_review_fields`](db/migrations/20261203_university_proposal_review_fields.sql),
and [`public_form_rate_limits`](db/migrations/20261203_public_form_rate_limits.sql).

### CMS photo library

Set `PHOTOS_S3_BUCKET` and `AWS_REGION` to let the Page Editor browse and preview
images already listed in `public.photo_library`. The app serves private images
through short-lived signed S3 URLs. Keep the bucket private and grant the app
role only the S3 read access required for the photo objects. Field uploads use
the separate `FIELD_PHOTOS_S3_BUCKET` configuration described below.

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
