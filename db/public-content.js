const { getPhotoUrl } = require('./photo-gallery');
const { impactPageFields } = require('./impact-page-fields');

const approvedReportMetrics = [
    'school_registrations',
    'people_served',
    'hours_contributed',
    'employee_count'
];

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

async function getProjects(db, latestByProject) {
    const rows = await db('projects as p')
        .leftJoin('pillars as pi', 'pi.pillar_id', 'p.pillar_id')
        .leftJoin('project_type as pt', 'pt.project_type_id', 'p.project_type_id')
        .where('p.is_published', true)
        .select(
            'p.project_id as id',
            'p.project_name as name',
            'p.project_description as summary',
            'p.image_url as imageUrl',
            'p.image_alt as imageAlt',
            'pt.project_type_name as projectType',
            'pi.pillar_name as pillar'
        )
        .orderBy('p.project_name');
    return rows.map((row, index) => {
        const report = latestByProject.get(String(row.id));
        return {
            ...row,
            id: String(row.id),
            pillar: row.pillar || 'Pillar to be confirmed',
            summary: null,
            result: formatProjectMetrics(report),
            asOfDate: report?.entry_date || null,
            anchorId: `project_card_${index + 1}`,
            url: `/our_impact#project_card_${index + 1}`
        };
    });
}

async function getBusinesses(db, latestByBusiness) {
    const rows = await db('businesses as b')
        .leftJoin('pillars as pi', 'pi.pillar_id', 'b.pillar_id')
        .where('b.is_published', true)
        .select(
            'b.business_id as id',
            'b.business_name as name',
            'b.description',
            'b.image_url as imageUrl',
            'b.image_alt as imageAlt',
            'b.num_jobs_created as jobsCreated',
            'pi.pillar_name as pillar'
        )
        .orderBy('b.business_name');
    return rows.map((row, index) => {
        const report = latestByBusiness.get(String(row.id));
        return {
            ...row,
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
    });
}

function dateValue(value) {
    if (!value) return 0;
    const date = new Date(value).getTime();
    return Number.isFinite(date) ? date : 0;
}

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

async function getPageContent(db, pageName, revisionId = null) {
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
        .where('p.page_name', pageName)
        .modify(query => {
            if (revisionId) query.where('pr.revision_id', revisionId);
            else query.where('p.published_revision_id', db.ref('pr.revision_id')).where('pr.status', 'published');
        })
        .select(
            'pc.field_key',
            'pc.content_type',
            'pc.content_value',
            'pc.photo_id'
        );

    const content = {};

    await Promise.all(rows.map(async row => {
        if (row.content_type === 'image') {
            let resolvedPhotoUrl = null;
            if (row.photo_id) {
                try {
                    resolvedPhotoUrl = await getPhotoUrl(db, row.photo_id);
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

async function getHomeContent(db, options = {}) {
    // Always retrieve published CMS content first.
    const content = await getPageContent(db, 'home', options.revisionId || null);
    if (!content['home.hero_image']) {
        try {
            content['home.hero_image'] = await getPhotoUrl(db, '1c8a90a2-8a18-49b7-97ba-f7e3b48082dc');
        } catch (error) {
            console.error('Unable to load the homepage hero photo:', error.message);
        }
    }
   

    // Default to empty lists if other data is unavailable.
    let featuredWork = [];
    let currentPartners = [];

    try {
        // Retrieve the latest approved field reports.
        const { latestByProject, latestByBusiness } =
            await latestApprovedReports(db);

        // Retrieve published projects, businesses, and partners.
        const [projects, businesses, partners] = await Promise.all([
            getProjects(db, latestByProject),
            getBusinesses(db, latestByBusiness),
            getCurrentPartners(db)
        ]);

        currentPartners = partners;

        // Build the featured work cards.
        featuredWork = [
            ...projects
                .filter(project => project.asOfDate)
                .map(project => ({
                    type: 'Project',
                    name: project.name,
                    summary: project.summary ||
                        `[PLACEHOLDER: Add an approved overview for ${project.name}.]`,
                    asOfDate: project.asOfDate,
                    url: project.url
                })),

            ...businesses
                .filter(business => business.asOfDate)
                .map(business => ({
                    type: 'Business',
                    name: business.name,
                    summary: business.summary ||
                        `[PLACEHOLDER: Add an approved overview for ${business.name}.]`,
                    asOfDate: business.asOfDate,
                    url: business.url
                }))
        ]
        .sort((a, b) =>
            dateValue(b.asOfDate) - dateValue(a.asOfDate)
        )
        .slice(0, 3);

    } catch (error) {
        console.error(
            'Unable to load homepage projects or partners:',
            error.message
        );
    }

    return {
        content,
        featuredWork,
        currentPartners
    };
}

async function getImpactContent(db) {
    const { latestByProject, latestByBusiness } = await latestApprovedReports(db);
    const [approvedProjects, approvedBusinesses] = await Promise.all([
        getProjects(db, latestByProject),
        getBusinesses(db, latestByBusiness)
    ]);
    return { approvedProjects, approvedBusinesses };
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
        } catch (error) {
            console.error('Unable to load impact hero photo:', error.message);
        }
    }
    return content;
}

module.exports = { getHomeContent, getImpactContent, getImpactPageContent, getPageContent };
