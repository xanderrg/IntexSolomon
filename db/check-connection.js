// Command-line PostgreSQL connectivity diagnostic. Checks database access and the field storage the web app depends on.

require('dotenv').config({ quiet: true });
const db = require('./connection');

async function checkFieldStorage() {
    const requirements = {
        'field_app.session': ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        'field_app.work': ['SELECT', 'INSERT'],
        'field_app.record': ['SELECT', 'INSERT', 'UPDATE'],
        'field_app.revision': ['SELECT', 'INSERT', 'UPDATE'],
        'field_app.photo': ['SELECT', 'INSERT'],
        'public.employees': ['SELECT'],
        'public.photo_library': ['SELECT', 'INSERT'],
        'public.projects': ['SELECT'],
        'public.businesses': ['SELECT'],
        'public.pillars': ['SELECT'],
        'public.project_type': ['SELECT'],
        'public.project_metrics': ['SELECT'],
        'public.metric_type': ['SELECT'],
        'public.field_record': ['SELECT', 'INSERT', 'UPDATE'],
        'public.field_record_metric': ['SELECT', 'INSERT', 'DELETE'],
    };
    const { rows } = await db.raw(`
        SELECT requirement.relation, needed.privilege, target.oid,
               has_schema_privilege(target.relnamespace, 'USAGE')
                 AND has_table_privilege(target.oid, needed.privilege) AS allowed
        FROM jsonb_each(?::jsonb) AS requirement(relation, privileges)
        CROSS JOIN LATERAL jsonb_array_elements_text(requirement.privileges) AS needed(privilege)
        LEFT JOIN pg_class AS target ON target.oid = to_regclass(requirement.relation)
    `, [JSON.stringify(requirements)]);
    const missing = new Set();
    for (const row of rows) {
        if (!row.oid) missing.add(`Missing table ${row.relation}`);
        else if (!row.allowed) missing.add(`Missing ${row.privilege} access to ${row.relation}`);
    }
    if (missing.size) {
        for (const message of missing) console.error(message);
        process.exitCode = 1;
        return;
    }
    await db.raw(`
        SELECT e.cognito_sub, e.field_access, e.field_active, e.field_display_name, w.project_id, w.business_id,
               p.project_type_id, b.project_type_id, p.gps_location, b.gps_location,
               photo.photo_library_id, photo.sha256, library.s3_file_key
        FROM public.employees e, field_app.work w, public.projects p,
             public.businesses b, public.field_record r, field_app.photo photo, public.photo_library library LIMIT 0
    `);
    const sequence = await db.raw(`
        SELECT has_sequence_privilege(pg_get_serial_sequence('field_app.work', 'id'), 'USAGE') AS allowed
    `);
    if (!sequence.rows[0].allowed) {
        console.error('Missing access to the field_app.work ID sequence.');
        process.exitCode = 1;
        return;
    }
    console.log('Field report tables and database permissions verified.');
}

async function checkConnection() {
    if (!db) {
        console.error('Set DATABASE_URL before checking the connection.');
        process.exitCode = 1;
        return;
    }

    try {
        await db.raw('SELECT 1');
        console.log('PostgreSQL connection verified.');
        if (process.argv.includes('--field')) await checkFieldStorage();
    } catch (error) {
        const code = error.code;
        const detail = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)
            ? ` (${code})`
            : '';
        console.error(`PostgreSQL connection check failed${detail}.`);
        process.exitCode = 1;
    } finally {
        await db.destroy();
    }
}

checkConnection().catch(() => {
    console.error('Failed to close the database connection pool.');
    process.exitCode = 1;
});
