# IntexSolomon
Repository made for full stack program designed for Solomon Rise and Care

## Offline field app

The public site stays at `/`. Field staff bookmark `/fieldapp/`, and reviewers visit
`/admin/field-records`. Users need no public navigation link to either workspace.

### Preview without a database or sign-in

Run `npm run preview:field` and open `http://localhost:3001/fieldapp/`. This
loopback-only preview uses sample assignments and keeps reports in the browser.
Use the same URL when reopening offline. Real sign-in, upload, and admin review
require the configuration below.

### Configure PostgreSQL and Cognito

1. Run [field/schema.sql](field/schema.sql) against the project database. This checkout
   contained no shared database schema, so the field app has its own `field_app`
   schema. Load the work and assignment tables from your team's approved project and
   business data when you integrate the public and admin modules.
2. Create a Cognito user pool and app client with managed login, authorization-code
   grant, PKCE, the `openid` scope, MFA required, and self-registration disabled.
   Enable refresh-token rotation with a short retry grace period and set refresh
   token validity to 90 days. Register these exact callback URLs for your HTTPS
   origin: `/fieldapp/auth/callback` and `/admin/auth/callback`.
3. Create each user in Cognito, add their immutable user `sub` and name to
   `field_app.staff`, and grant `field_access` or `admin_access` as appropriate.
   Assign field staff to work via `field_app.assignment`.
4. Set these environment variables and run `npm ci` and `npm start`. Use HTTPS in
   production and supply secrets via your deployment's secret configuration.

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

On Elastic Beanstalk the app assumes one trusted HTTPS-terminating proxy. Limit
direct access to the app instances to the load balancer. Keep the runtime role
separate from the schema owner, restrict database access, and configure periodic
cleanup of expired session rows and orphaned incomplete uploads.

### How it works

- The service worker caches generic EJS shells only. IndexedDB stores the worker's
  assigned project and business names, drafts, consent details, and compressed photos per device.
  Increment the shell cache version when deploying changes to cached files.
- Offline access runs for 45 days after the last successful authorization check.
  The field cookie lasts up to 90 days. The admin cookie lasts eight hours and
  has a separate sign-in. Use a device passcode. The app cannot revoke downloads
  on a device that stays offline or recover storage the browser or user clears.
- On reconnect, the client checks the active account and uploads only its queued
  entries. Open Saved records from the hamburger menu to continue a draft or edit a queued record. Editing moves it back to drafts until it is saved again. Metadata and individual photos use stable IDs. Review starts after
  all photos are received. A retry may resend a photo, but cannot create duplicates.
- The field form starts with a project or business dropdown. For conflict testing,
  open `/fieldapp/?edit=RECORD_ID` online to download a submitted report for editing.
  When another version was submitted first, admin review retains both versions.
- To revoke a lost phone's server session, delete its session row. Setting a staff
  member inactive blocks all their sync and review requests. Sign-out locks the
  local view and retains unsynced records for the same staff account.

### Acceptance check on a field phone

Sign in on Wi-Fi and check **Ready offline**. Enable airplane mode, reopen the
bookmark, and save ten reports with photos. Close and reopen the app again.
Reconnect, interrupt one upload, then retry. Confirm the administrator sees
ten complete reports without duplicates. Separately, download the same report
to two phones signed into the same field account, edit both offline, and
confirm the later upload appears as a conflict. Expire a field session and
verify the queue survives sign-in and is uploaded only for its original owner.
