// Runs field SQL using the current database or transaction and preserves operational context for logging.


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
        // Covers failures before Knex emits query-error, such as pool acquisition.
        logDatabaseError(error);
        throw error;
    }
}
