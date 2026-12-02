const db = require('./connection');

async function checkConnection() {
    if (!db) {
        console.error('Set DATABASE_URL before checking the connection.');
        process.exitCode = 1;
        return;
    }

    try {
        await db.raw('SELECT 1');
        console.log('PostgreSQL connection verified.');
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
