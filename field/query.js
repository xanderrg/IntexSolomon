
const { logDatabaseError } = require('../db/databaseLogger');

// The field SQL uses numbered PostgreSQL placeholders.
// Pass their values separately through Knex.
module.exports = async function query(db, sql, values = []) {
    const bindings = [];

    const statement = sql.replace(/\$(\d+)/g, (_, index) => {
        bindings.push(values[Number(index) - 1]);
        return '?';
    });

    try {
        return await db.raw(statement, bindings);
    } catch (error) {
    if (!error.fieldDbLogged) {
        logDatabaseError(error, {
            errorType: classifyDatabaseError(error),
            route: 'field_app_query'
        });

        error.fieldDbLogged = true;
    }

    throw error;
}
}

function classifyDatabaseError(error) {
    const code = error.code || '';
    const message = error.message || '';

    if (
        ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND',
         'EHOSTUNREACH', '08001', '08006'].includes(code) ||
        /timeout expired|connection terminated|failed to acquire a connection/i.test(message)
    ) {
        return 'connection_failure';
    }

    return 'query_failure';
}
