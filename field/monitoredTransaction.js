// Wraps field database transactions in operation logging so failures can be tied to the part of the workflow that triggered them.

const { logDatabaseError, withDatabaseOperation } = require('../db/databaseLogger');

// Knex query-error events cover failures inside the transaction. This boundary
// catches acquisition, begin, commit, and rollback errors that occur without a
// query event, while the logger suppresses errors already recorded below it.
module.exports = function monitoredTransaction(db, callback, operation) {
  return withDatabaseOperation(operation, async () => {
    try {
      return await db.transaction(callback);
    } catch (error) {
      logDatabaseError(error, { operation });
      throw error;
    }
  });
};
