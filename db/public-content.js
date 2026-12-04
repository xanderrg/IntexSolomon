// Builds public page models from published content and approved field data, including the project and business results shown to visitors.

const { getPhotoUrl } = require('./photo-gallery');
const { impactPageFields } = require('./impact-page-fields');
const {
    getInvolvedTextFields,
    getInvolvedImageFieldKeys
} = require('./get-involved-page-fields');

const approvedReportMetrics = [
    'school_registrations',
    'people_served',
    'hours_contributed',
    'employee_count'
];

// Retrieve approved field measurements used to build the public results.
async function latestApprovedReports(db) {
    const reports = await db('field_record')
        .select('project_id', 'business_id', 'entry_date', ...approvedReportMetrics)
        .whereRaw('LOWER(review_status) = ?', ['approved'])
        .whereNotNull('entry_date')
        .where((query) => query.whereNotNull('project_id').orWhereNotNull('business_id'))
        .orderBy('entry_date', 'desc');

    const latestByProject = new Map();
    const latestByBusiness = new Map();
    for (const report of reports) {
        if (report.project_id != null && !latestByProject.has(String(report.project_id))) {
            latestByProject.set(String(report.project_id), report);
        }
        if (report.business_id != null && !latestByBusiness.has(String(report.business_id))) {
            latestByBusiness.set(String(report.business_id), report);
        }
    }
    return { latestByProject, latestByBusiness };
}

function formatProjectMetrics(report) {
    if (!report) return null;
    const metrics = [];
    if (report.school_registrations != null) {
        metrics.push(`${report.school_registrations} school registrations`);
    }
    if (report.people_served != null) {
        metrics.push(`${report.people_served} people served`);
    }
    if (report.hours_contributed != null) {
        metrics.push(`${report.hours_contributed} hours contributed`);
    }
    return metrics.length ? metrics.join(' · ') : null;
}

// Combine published project metadata and the latest approved results for display.
async function getProjects(db, latestByProject) {
    const rows = await db('projects as p')
        .leftJoin('pillars as pi', 'pi.pillar_id', 'p.pillar_id')
        .leftJoin('project_type as pt', 'pt.project_type_id', 'p.project_type_id')
        .leftJoin('photo_library as photo', 'photo.photo_id', 'p.photo_id')
        .where('p.is_published', true)
        .select(
            'p.project_id as id',
            'p.project_name as name',
            'p.project_description as summary',
            'p.photo_id as photoId',
            'photo.alt_text as imageAlt',
            'pt.project_type_name as projectType',
            'pi.pillar_name as pillar'
        )
        .orderBy('p.project_name');
    return Promise.all(rows.map(async (row, index) => {
        const report = latestByProject.get(String(row.id));
        return {
            ...row,
            imageUrl: row.photoId ? await getPhotoUrl(db, row.photoId) : null,
            id: String(row.id),
            pillar: row.pillar || 'Pillar to be confirmed',
            summary: null,
            result: formatProjectMetrics(report),
            asOfDate: report?.entry_date || null,
            anchorId: `project_card_${index + 1}`,
            url: `/our_impact#project_card_${index + 1}`
        };
    }));
}

// Combine published business metadata with approved report values.
async function getBusinesses(db, latestByBusiness) {
    const rows = await db('businesses as b')
        .leftJoin('pillars as pi', 'pi.pillar_id', 'b.pillar_id')
        .leftJoin('photo_library as photo', 'photo.photo_id', 'b.photo_id')
        .where('b.is_published', true)
        .select(
            'b.business_id as id',
            'b.business_name as name',
            'b.description',
            'b.photo_id as photoId',
            'photo.alt_text as imageAlt',
            'b.num_jobs_created as jobsCreated',
            'pi.pillar_name as pillar'
        )
        .orderBy('b.business_name');
    return Promise.all(rows.map(async (row, index) => {
        const report = latestByBusiness.get(String(row.id));
        return {
            ...row,
            imageUrl: row.photoId ? await getPhotoUrl(db, row.photoId) : null,
            id: String(row.id),
            pillar: row.pillar || 'Pillar to be confirmed',
            summary: row.description || null,
            result: row.jobsCreated == null ? null : `${row.jobsCreated} jobs created`,
            startDate: null,
            progress: null,
            asOfDate: report?.entry_date || null,
            reportedEmployees: report?.employee_count ?? null,
            anchorId: `business_card_${index + 1}`,
            url: `/our_impact#business_card_${index + 1}`
        };
    }));
}

// Use the Solomon Islands calendar when choosing the reporting year.
function getSolomonCalendarYear(date = new Date()) {
    return Number(new Intl.DateTimeFormat('en', {
        timeZone: 'Pacific/Guadalcanal',
        year: 'numeric'
    }).format(date));
}

async function configuredMetric(db, projectTypeName, preferredNames) {
    const rows = await db('project_type as pt')
        .join('project_metrics as pm', 'pm.project_type_id', 'pt.project_type_id')
        .join('metric_type as mt', 'mt.metric_id', 'pm.metric_id')
        .whereRaw('LOWER(TRIM(pt.project_type_name)) = ?', [projectTypeName.toLowerCase()])
        .select('mt.metric_id', 'mt.metric_type_name');

    for (const preferredName of preferredNames) {
        const match = rows.find(row =>
            String(row.metric_type_name).trim().toLowerCase() === preferredName.toLowerCase());
        if (match) return match;
    }
    return null;
}

// Aggregate the headline metrics for the public impact presentation.
async function getImpactSnapshot(db, calendarYear = getSolomonCalendarYear()) {
    const [employeeMetric, registrationMetric] = await Promise.all([
        configuredMetric(db, 'Business', ['Employee Count', 'People Impacted']),
        configuredMetric(db, 'School Fee Support', ['People Impacted', 'School Registrations', 'People Served'])
    ]);
    const schoolLegacyValue = registrationMetric?.metric_type_name?.trim().toLowerCase() === 'people served'
        ? 'fr.people_served::numeric'
        : 'fr.school_registrations::numeric';
    const yearStart = `${calendarYear}-01-01`;
    const nextYearStart = `${calendarYear + 1}-01-01`;

    const [jobsResult, washResult, schoolResult] = await Promise.all([
        db.raw(`
            SELECT COALESCE(SUM(latest.employee_count), 0) AS total
            FROM (
                SELECT DISTINCT ON (b.business_id)
                    COALESCE(frm.numeric_value, fr.employee_count::numeric) AS employee_count
                FROM public.businesses AS b
                JOIN public.project_type AS pt
                  ON pt.project_type_id = b.project_type_id
                JOIN public.field_record AS fr
                  ON fr.business_id = b.business_id
                LEFT JOIN public.field_record_metric AS frm
                  ON frm.field_record_id = fr.field_record_id
                 AND frm.metric_id = ?
                WHERE b.is_published = TRUE
                  AND LOWER(TRIM(pt.project_type_name)) = 'business'
                  AND LOWER(TRIM(fr.review_status)) = 'approved'
                  AND COALESCE(frm.numeric_value, fr.employee_count::numeric) IS NOT NULL
                ORDER BY b.business_id, fr.entry_date DESC NULLS LAST,
                         fr.reviewed_at DESC NULLS LAST, fr.field_record_id DESC
            ) AS latest
        `, [employeeMetric?.metric_id || null]),
        db('projects as p')
            .join('project_type as pt', 'pt.project_type_id', 'p.project_type_id')
            .where('p.is_published', true)
            .whereRaw('LOWER(TRIM(pt.project_type_name)) = ?', ['wash station'])
            .countDistinct({ total: 'p.project_id' })
            .first(),
        db.raw(`
            SELECT COALESCE(SUM(COALESCE(frm.numeric_value, ${schoolLegacyValue})), 0) AS total
            FROM public.field_record AS fr
            JOIN public.projects AS p
              ON p.project_id = fr.project_id
             AND p.is_published = TRUE
            JOIN public.project_type AS pt
              ON pt.project_type_id = p.project_type_id
            LEFT JOIN public.field_record_metric AS frm
              ON frm.field_record_id = fr.field_record_id
             AND frm.metric_id = ?
            WHERE LOWER(TRIM(pt.project_type_name)) = 'school fee support'
              AND LOWER(TRIM(fr.review_status)) = 'approved'
              AND fr.entry_date >= ?::date
              AND fr.entry_date < ?::date
              AND COALESCE(frm.numeric_value, ${schoolLegacyValue}) IS NOT NULL
        `, [registrationMetric?.metric_id || null, yearStart, nextYearStart])
    ]);

    return {
        calendarYear,
        jobsCreated: Number(jobsResult.rows[0]?.total || 0),
        washStations: Number(washResult?.total || 0),
        schoolRegistrations: Number(schoolResult.rows[0]?.total || 0)
    };
}

// Read published partner profiles for the public site.
async function getCurrentPartners(db) {
    const rows = await db('partners')
        .where('is_published', true)
        .select(
            'partner_id as id',
            'partner_name as name',
            'partner_description as description',
            'website_url as websiteUrl',
            'logo_url as logoUrl',
            'logo_alt_text as logoAlt',
            'display_order as displayOrder'
        )
        .orderBy('display_order')
        .orderBy('partner_name');
    return rows;
}

// Read the published CMS values for a page and return them to its template.
async function getPageContent(db, pageName, revisionId = null, options = {}) {
    const rows = await db('pages as p')
        .join(
            'page_revision as pr',
            'p.page_id',
            'pr.page_id'
        )
        .join(
            'page_content as pc',
            'pr.revision_id',
            'pc.revision_id'
        )
        .leftJoin('photo_library as photo', 'photo.photo_id', 'pc.photo_id')
        .where('p.page_name', pageName)
        .modify(query => {
            if (revisionId) query.where('pr.revision_id', revisionId);
            else query.where('p.published_revision_id', db.ref('pr.revision_id')).where('pr.status', 'published');
        })
        .select(
            'pc.field_key',
            'pc.content_type',
            'pc.content_value',
            'pc.photo_id',
            'photo.alt_text as image_alt_text'
        );

    const content = {};

    await Promise.all(rows.map(async row => {
        if (row.content_type === 'image') {
            content[`${row.field_key}__alt_text`] = row.image_alt_text || '';
            let resolvedPhotoUrl = null;
            if (row.photo_id) {
                try {
                    resolvedPhotoUrl = await getPhotoUrl(db, row.photo_id, {
                        bucket: options.photoBucket
                    });
                } catch (error) {
                    console.error(`Unable to resolve CMS image ${row.field_key}:`, error.message);
                }
            }
            content[row.field_key] = resolvedPhotoUrl || safeLegacyImageUrl(row.content_value);
        } else {
            content[row.field_key] = row.content_value;
        }
    }));

    return content;
}

function safeLegacyImageUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return '';
        return url.toString();
    } catch {
        return '';
    }
}

// Assemble the CMS fields and data the homepage expects.
async function getHomeContent(db, options = {}) {
    // Always retrieve published CMS content first.
    const content = await getPageContent(db, 'home', options.revisionId || null);
    if (!content['home.hero_image']) {
        try {
            content['home.hero_image'] = await getPhotoUrl(db, '1c8a90a2-8a18-49b7-97ba-f7e3b48082dc');
            const photo = await db('photo_library').where({ photo_id: '1c8a90a2-8a18-49b7-97ba-f7e3b48082dc' }).first('alt_text');
            content['home.hero_image__alt_text'] = photo?.alt_text || '';
        } catch (error) {
            console.error('Unable to load the homepage hero photo:', error.message);
        }
    }

    let currentPartners = [];
    try {
        currentPartners = await getCurrentPartners(db);
    } catch (error) {
        console.error('Unable to load homepage partners:', error.message);
    }

    return { content, currentPartners };
}

// Assemble the impact page’s project and business data.
async function getImpactContent(db) {
    const [{ latestByProject, latestByBusiness }, impactSnapshot] = await Promise.all([
        latestApprovedReports(db),
        getImpactSnapshot(db)
    ]);
    const [approvedProjects, approvedBusinesses] = await Promise.all([
        getProjects(db, latestByProject).catch(error => {
            console.error('Unable to load impact projects:', error.message);
            return [];
        }),
        getBusinesses(db, latestByBusiness).catch(error => {
            console.error('Unable to load impact businesses:', error.message);
            return [];
        })
    ]);
    return { approvedProjects, approvedBusinesses, impactSnapshot };
}

async function getImpactPageContent(db, options = {}) {
    const content = await getPageContent(db, 'our_impact', options.revisionId || null);
    for (const field of impactPageFields) {
        if (content[field.field_key] === undefined) {
            content[field.field_key] = field.content_value;
        }
    }
    if (!content['impact.hero_image']) {
        try {
            content['impact.hero_image'] = await getPhotoUrl(db, process.env.IMPACT_HERO_PHOTO_ID);
            const photo = process.env.IMPACT_HERO_PHOTO_ID
                ? await db('photo_library').where({ photo_id: process.env.IMPACT_HERO_PHOTO_ID }).first('alt_text')
                : null;
            content['impact.hero_image__alt_text'] = photo?.alt_text || '';
        } catch (error) {
            console.error('Unable to load impact hero photo:', error.message);
        }
    }
    return content;
}

// Read the published content used by Get Involved.
async function getGetInvolvedPageContent(db, options = {}) {
    const content = await getPageContent(
        db,
        'get_involved',
        options.revisionId || null,
        { photoBucket: options.photoBucket }
    );
    for (const field of getInvolvedTextFields) {
        if (content[field.field_key] === undefined) {
            content[field.field_key] = field.content_value;
        }
    }
    for (const fieldKey of getInvolvedImageFieldKeys) {
        if (content[fieldKey] === undefined) content[fieldKey] = '';
    }
    return content;
}

module.exports = {
    getHomeContent,
    getImpactContent,
    getImpactSnapshot,
    getSolomonCalendarYear,
    getImpactPageContent,
    getGetInvolvedPageContent,
    getPageContent
};
