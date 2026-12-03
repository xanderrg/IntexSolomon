function logDatabaseError(error, context = {}) {
    console.error(JSON.stringify({
        event: "database_error",
        timestamp: new Date().toISOString(),
        errorCode: error.code || "UNKNOWN",
        errorType: context.errorType || "query_failure",
        route: context.route || "unknown"
    }));
}

module.exports = { logDatabaseError };