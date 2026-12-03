
const { logDatabaseError } = require('../db/databaseLogger');

async function monitoredTransaction(db, callback, operation) {
    let queryFailureLogged = false;

    try {
        return await db.transaction(async trx => {
            try {
                return await callback(trx);
            } catch (error) {
                // A query inside this transaction may already
                // have logged the same error.
                queryFailureLogged = Boolean(error.fieldDbLogged);
                throw error;
            }
        });
    } catch (error) {
        if (!queryFailureLogged && !error.fieldDbLogged) {
            logDatabaseError(error, {
                errorType: classifyError(error),
                route: operation
            });

            error.fieldDbLogged = true;
        }

        throw error;
    }
}

function classifyError(error) {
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

module.exports = monitoredTransaction;
