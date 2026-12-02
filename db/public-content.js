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
    // The provided schema has no project description or publication flag yet.
    // For now, rows in projects are treated as public and overview text stays a placeholder.
    const rows = await db('projects as p')
        .leftJoin('pillars as pi', 'pi.pillar_id', 'p.pillar_id')
        .select(
            'p.project_id as id',
            'p.project_name as name',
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

async function getHomeContent(db) {
    const { latestByProject, latestByBusiness } = await latestApprovedReports(db);
    const [projects, businesses] = await Promise.all([
        getProjects(db, latestByProject),
        getBusinesses(db, latestByBusiness)
    ]);

    const featuredWork = [
        ...projects.filter((project) => project.asOfDate).map((project) => ({
            type: 'Project',
            name: project.name,
            summary: project.summary || `[PLACEHOLDER: Add an approved overview for ${project.name}.]`,
            asOfDate: project.asOfDate,
            url: project.url
        })),
        ...businesses.filter((business) => business.asOfDate).map((business) => ({
            type: 'Business',
            name: business.name,
            summary: business.summary || `[PLACEHOLDER: Add an approved overview for ${business.name}.]`,
            asOfDate: business.asOfDate,
            url: business.url
        }))
    ].sort((a, b) => dateValue(b.asOfDate) - dateValue(a.asOfDate));

    return { featuredWork: featuredWork.slice(0, 3) };
}

async function getImpactContent(db) {
    const { latestByProject, latestByBusiness } = await latestApprovedReports(db);
    const [approvedProjects, approvedBusinesses] = await Promise.all([
        getProjects(db, latestByProject),
        getBusinesses(db, latestByBusiness)
    ]);
    return { approvedProjects, approvedBusinesses };
}

module.exports = { getHomeContent, getImpactContent };
