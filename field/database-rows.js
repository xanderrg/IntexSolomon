// Shapes field report data for persistence in the shared database tables.

const { randomUUID } = require('node:crypto');

// Call after authorization and S3 uploads. The server supplies the trusted
// employee and project/business IDs, plus the actual S3 keys and database photo IDs.
// This adapter builds rows only. The database integration should write them in one transaction.
function buildFieldRows(report, { employeeId, target, uploadedPhotos }) {
  if (employeeId == null || target?.id == null || !['project', 'business'].includes(target.kind)) {
    throw new Error('A verified employee and one project or business are required.');
  }
  const fieldRecord = {
    field_record_id: report.id,
    project_id: target.kind === 'project' ? target.id : null,
    business_id: target.kind === 'business' ? target.id : null,
    hours_contributed: report.hours ?? null,
    people_served: report.people ?? null,
    entry_date: report.date,
    // PostgreSQL point uses x, y. Longitude is x and latitude is y.
    gps_location: '(' + report.lon + ',' + report.lat + ')',
    field_note: report.note || null,
    school_registrations: report.schoolRegistrations ?? null,
    employee_count: report.employees ?? null,
    monthly_revenue: report.revenue ?? null,
    recorded_by: employeeId,
    review_status: 'pending',
  };

  const photoLibrary = [];
  const fieldContent = [];
  const contentIds = new Map();
  for (const localPhotoId of report.photos) {
    const uploaded = uploadedPhotos.get(localPhotoId);
    if (uploaded?.photo_id == null || !uploaded.s3_file_key) {
      throw new Error('Each selected photo must be uploaded before building content rows.');
    }
    // The offline photo UUID also gives its corresponding content row a stable ID.
    contentIds.set(localPhotoId, localPhotoId);
    photoLibrary.push({ photo_id: uploaded.photo_id, s3_file_key: uploaded.s3_file_key });
    fieldContent.push({
      content_id: localPhotoId, field_record_id: report.id, photo_id: uploaded.photo_id, story_text: null,
    });
  }
  if (report.story) {
    const contentId = report.storyContentId || randomUUID();
    contentIds.set('story', contentId);
    fieldContent.push({
      content_id: contentId, field_record_id: report.id, photo_id: null, story_text: report.story,
    });
  }

  const contentConsent = report.consents.map(consent => {
    const contentId = contentIds.get(consent.content);
    if (!contentId) throw new Error('Consent must refer to a photo or story in this report.');
    const [first, ...last] = (consent.subject || '').trim().split(/\s+/);
    return {
      consent_id: consent.id || randomUUID(),
      content_id: contentId,
      subject_first: consent.subject_first ?? first,
      subject_last: consent.subject_last ?? last.join(' '),
      guardian_first: consent.guardian ? consent.guardian_first || null : null,
      guardian_last: consent.guardian ? consent.guardian_last || null : null,
      granted_by: consent.grantedBy,
      is_guardian: consent.guardian,
      granted_at: consent.grantedAt,
      withdrawn_at: consent.withdrawnAt ?? null,
    };
  });
  return { fieldRecord, fieldContent, contentConsent, photoLibrary };
}

module.exports = { buildFieldRows };
