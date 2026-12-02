# Public website and admin editability map

This is an implementation handoff for making SR&C's existing public pages manageable from an authenticated admin view. It separates editorial content from records and metrics that should be calculated from operational data.

## Source of truth

- Field reports use the team's `field_record` table. Approved field records are the source for public impact metrics and map locations.
- The field worker app may support offline work, but it must sync into the same `field_record` model used by the public site.
- Project and business profiles are maintained as records. A field report can reference a project or a business.
- The EJS templates currently contain static fallback copy. `data-dynamic-field` attributes identify many of those copy fields, but they are markers only; the admin editor and page-content persistence still need to be built.
- `db/public-content.js` currently selects the latest approved report per project/business for cards. It does not yet calculate the snapshot totals shown on Our Impact.
- The admin page is currently a placeholder. The current `/admin` guard checks a session boolean and is not a production login/authorization implementation. Use the AWS identity/MFA setup and enforce role checks on every admin route.

## Public page component inventory

| Public component | What staff should be able to manage | Data behavior / notes |
| --- | --- | --- |
| Shared header | Replace logo image; set logo alt text; optionally update organization wordmark | Keep navigation destinations and main page structure fixed in code. |
| Shared footer | Brief contact copy and link to the inquiry form | Page link should remain a stable route. |
| Home: hero, legal status, story | Eyebrow, heading, summary, legal text, story text, story image and alt text | Store editable copy as page sections with drafts and published versions. |
| Home: pillars | Pillar name, short description, image, image alt text | Pillar identifiers should remain stable for inquiry and project associations. |
| Home: featured work | Optional editorial pin/ordering; profile image and alt text | Default is the three most recently reported projects/businesses using approved field records. Do not let editors type over computed report metrics. |
| Home: partners | Partner name, logo, alt text, optional approved link, display order | Model as repeatable partner records, not one hard-coded text field. |
| Our Impact: introduction and section copy | Intro, section headings, explanatory notes and labels | Use editable page-section content. |
| Our Impact: snapshot metrics | Metric labels, descriptions, and calculation definitions | Metric values and “as of” dates are calculated from approved `field_record` entries. Admins should not edit displayed totals directly. |
| Our Impact: map | Intro/help text and map visibility settings | Pins come from approved field records associated with projects/businesses and containing GPS. Resolve public location precision before exposing raw GPS. Provide a matching accessible location list. |
| Our Impact: project/business cards | Name, pillar association, public summary, image and alt text, publish status | Profile data is editable; results and report dates are derived from approved field records. |
| Transparency landing section | Short descriptions and links for Annual, Financial, and Governance reports | Link each card to its category page. |
| Annual, Financial, Governance report pages | Upload report file, title, year, summary, publication status, display order | The ERD's reports collection should distinguish the three categories. Reuse one page template filtered by category, with the latest report summary and older reports grouped by year. |
| Get Involved: intro and opportunity cards | Headings, descriptions, section copy, images/alt text if added | The inquiry form's fields and validation are functional behavior; keep them controlled by code/config unless the team explicitly wants an option manager. |
| Get Involved: leadership | Leader name, role, biography, portrait and alt text | Repeatable profile records; publish only approved entries. |
| Get Involved: university opportunities | Opportunity area headings and descriptions; future opportunity records | Keep public opportunity listings distinct from submitted student proposals and inquiries. |

## Admin modules

1. **Dashboard:** pending field reviews, inquiries awaiting response, draft content awaiting review, and consent/media items that block publication.
2. **Inquiries / CRM:** search and filter contacts and inquiries; assign an employee; update status; add notes and activity history; track first response and the five-business-day reminder. Assignment is staff-only and never appears on the public form.
3. **Field reports:** review submitted records and related media/consent; approve or reject with reviewer and timestamp; preserve corrections/history. Public metrics and pins consume approved records only.
4. **Public content:** edit page sections, profiles, partners, and public project/business descriptions; preview; publish or restore a prior version according to the content workflow.
5. **Media library:** upload/replace images and logos; store object key, type, upload metadata, usage, and required alt text per placement. Keep private originals and public renditions separate when needed.
6. **Consent and stories:** manage stories and photos as distinct consent scopes; show consent state, grant/withdraw dates, and block public publication when consent is missing or withdrawn.
7. **Reports library:** manage Annual, Financial, and Governance documents with title, category, year, short summary, file, publication state, and ordering.
8. **Projects and businesses:** manage profiles, pillar, image/alt text, public visibility, and links to field reports. Keep reported metrics read-only/calculated.
9. **Staff and access:** manage role assignments through the AWS identity subject; do not store passwords or MFA codes in the application database.
10. **Audit history:** record who changed assignments, statuses, public content, consent, report files, permissions, and publication state, and when.

## Roles and boundaries

| Role | Intended access |
| --- | --- |
| Admin | Manage staff roles, CRM assignments, donor/contact exports, content publishing, report library, project/business profiles, and field review permissions. Sensitive exports and permission changes are audited. |
| Editor | Create and edit public page content, media, profiles, partner/leadership records, and report listings. Does not manage staff permissions or download donor information. Confirm whether Editors may publish directly or submit changes for Admin approval. |
| Viewer | Read the data and donor/contact information needed for their work; cannot edit or export. Record access to sensitive donor information. |
| Field Worker | Submit offline-capable field reports and photos, view assigned projects/businesses, and see only their permitted work. Separate from the public-content roles. |

Enforce permissions in server routes and database access, not only by hiding buttons in the admin page. AWS handles sign-in/MFA; the app still needs to map the authenticated identity to an active staff row and authorized role.

## Data requirements to confirm in the ERD / SQL

- `inquiries`: staff-only assigned employee reference; created/updated timestamps; status; first-response timestamp or equivalent response activity; keep assignment off the public form.
- `inquiry_activity`: record assignment, staff notes, sent replies, status changes, and reminder/response events with actor and timestamp.
- `employees` / roles: stable AWS identity subject, active flag, and role assignments. Replace the single free-text `admin_role` with controlled roles/permissions. Do not persist passwords if AWS identity is the authenticator.
- `page_section`: version plus draft/published state, editor, timestamps, and publication metadata. Coordinate this with the teammate implementing version control so we do not duplicate their design.
- `reports`: category (`annual`, `financial`, `governance`), title, year, summary, file/object key, publication state, ordering, uploader/reviewer, and timestamps. Confirm the edited ERD includes these fields and update the SQL script to match it.
- Media/photo records: S3 object key, MIME/type, dimensions if useful, status, and alt text associated with each use of an image. A shared image can need different alt text in different contexts.
- Consent: distinguish consent to publish a story from consent to publish a photo; connect each consent record to the relevant content/media, and preserve withdrawn consent history.
- Project/business profiles: approved public summary, image association, alt text, publication state for both types, pillar association, and any public map-location policy.
- `field_record`: project/business association, pillar/date/metrics, GPS, recorder, reviewer, status, and timestamps. Add constraints so a record cannot be ambiguously linked to both or neither work type if that matches the form rules.
- Snapshot metrics: ensure every public metric has an input field or metric row in the report schema, a reporting period, and a documented aggregation rule. The current SQL includes `school_registrations`, `people_served`, `hours_contributed`, `employee_count`, and `monthly_revenue`, but has no dedicated fields for the displayed WASH-station or food-support totals. `people_served` should not silently stand in for households, stations, or school enrollment.

## Metric calculation contract

Build a public metrics query/service that:

1. Reads approved field records only and excludes pending, rejected, or superseded entries.
2. Applies a defined date range for each metric and returns the latest included date as its “as of” value.
3. Uses a documented aggregation rule: sum additive activity, use the latest approved snapshot for current-state counts, or count distinct entities when the data supports de-duplication.
4. Handles empty data safely and returns the source and reporting period for the UI.
5. Is reused by Home and Our Impact so the same metric cannot show different totals on different pages.

| Display metric | Candidate source | Calculation / gap to resolve |
| --- | --- | --- |
| School registrations / children in school | `field_record.school_registrations` | Sum only if each entry counts new students within a defined period. If it is a recurring enrollment snapshot, use the current-period snapshot or a distinct registration source to prevent repeat counting. |
| People served | `field_record.people_served` | Sum only if entries count new, non-overlapping people. Define whether the value means unique people, households, or visits. |
| WASH stations built | No dedicated field in the current SQL | Add a dedicated field/metric and clarify whether each report records newly built stations or a cumulative total. |
| Households receiving food support | No dedicated field in the current SQL | Add a dedicated field/metric and decide whether the public value means unique households per year or current active households. |
| Employee count / jobs | `field_record.employee_count`, `businesses.num_jobs_created` | Employee count is a latest snapshot, not a sum of repeated reports. Define whether “employees” means SR&C staff, business employees, or jobs created. |
| Hours contributed | `field_record.hours_contributed` | Usually sum within a stated period; avoid counting corrected/resubmitted revisions twice. |
| Monthly revenue | `field_record.monthly_revenue` | Aggregate by business and month; repeated submissions for the same business/month need a replacement/revision rule. |

For a small, stable metric set, dedicated typed columns on `field_record` are straightforward. If metrics vary by pillar or will grow, use a metric catalog and `field_record_metric` rows (metric key, value, unit, and reporting period) so the form and aggregation rules can expand without adding a column for each new measure. Choose one approach with the field-form owner before implementing totals.

## Workflow rules

- **Five-business-day reminder:** calculate a due date from inquiry creation using the team's business calendar and time zone; flag inquiries that have no recorded human response when due. A generated AI email draft does not count as a response. Define who is notified and whether reminders repeat.
- **AI email assistance:** Gemini creates a draft linked to the inquiry; a human reviews and approves it before sending. Store approval and sent events in the activity history. Never send generated text automatically.
- **Map pins:** use approved field records with valid GPS and work association. Before release, decide whether pins represent individual reports, grouped work locations, or a public/generalized location so private household coordinates are not exposed.
- **Image publishing:** every non-decorative image needs meaningful alt text. Decorative images should be explicitly marked as decorative. Consent must be valid before a photo or identifying story is public.
- **Confirm destructive changes:** require confirmation for deletion, replacement of an existing published asset/document, role changes, donor exports, and changes that affect published content. Prefer archive/unpublish to hard deletion where records must be retained.

## Suggested implementation order

1. Agree on this component inventory and the ERD fields for reports, staff roles, inquiry ownership, timestamps, consent, and media.
2. Finalize the public-content versioning model with the teammate responsible for editability.
3. Implement AWS-backed login and server-side role authorization.
4. Build the admin dashboard and inquiry assignment/follow-up workflow.
5. Build field review and consent-aware story/photo publishing.
6. Build page-section/profile/media editing and previews.
7. Build the three report category pages and admin report library.
8. Connect metrics and map pins to approved field records, then verify map privacy and accessibility.
9. Add Gemini draft review, reminder notifications, audit visibility, and operational backup/restore procedures.

## Open decisions for the team

- Should Editors publish directly, or submit drafts to an Admin for approval?
- Should a map pin represent each approved field report or a grouped/generalized project/business location?
- Which public metrics are sums, latest values, or distinct counts, and over what date range?
- Which exact field metrics will be collected, and are reported values incremental for that period or cumulative snapshots?
- What counts as a human response for the five-business-day SLA, and what is the business-day calendar/time zone?
- Which consent form wording, scope, and evidence must be retained for photos versus written stories?
- Should changing a report document replace the old file or create a new version in the public archive?
