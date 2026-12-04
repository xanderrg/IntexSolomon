// Classifies database errors and records operation outcomes with request IDs. Staff can use these signals to diagnose database reliability.

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');

const fieldContext = new AsyncLocalStorage();

function emit(event) {
  console.error(JSON.stringify({ timestamp: new Date().toISOString(), ...event }));
}

// Translate database error codes into categories useful for operational monitoring.
function classifyDatabaseError(error) {
  const code = error?.code || error?.originalError?.code || '';
  const message = error?.message || '';
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', '08001', '08006', '08003', '08004', '08007', '08P01', '53300'].includes(code) ||
      /timeout expired|connection terminated|failed to acquire a connection|acquire connection timeout/i.test(message)) {
    return 'connection_failure';
  }
  return 'query_failure';
}

function logDatabaseError(error, context = {}) {
  if (error && error.fieldDbLogged) return;
  const request = fieldContext.getStore();
  emit({
    event: 'database_error',
    errorType: context.errorType || classifyDatabaseError(error),
    errorCode: error?.code || error?.originalError?.code || 'UNKNOWN',
    operation: context.operation || request?.operation || 'field_database_operation',
    requestId: context.requestId || request?.requestId,
  });
  if (error && (typeof error === 'object' || typeof error === 'function')) error.fieldDbLogged = true;
}

// Carry request metadata into the field database logging context.
function fieldRequest(req, res, next) {
  const supplied = req.get('x-request-id');
  const requestId = typeof supplied === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(supplied)
    ? supplied : randomUUID();
  res.set('X-Request-ID', requestId);
  fieldContext.run({ requestId, operation: 'field_request' }, next);
}

// Associate database work with the operation that triggered it.
function withDatabaseOperation(operation, callback) {
  const current = fieldContext.getStore();
  if (!current) return callback();
  return fieldContext.run({ ...current, operation }, callback);
}

// Record the outcome of database work with the available request context.
function monitorFieldDatabase(db) {
  if (!db || db.__fieldDbMonitorAttached) return;
  Object.defineProperty(db, '__fieldDbMonitorAttached', { value: true });
  db.on('query', query => {
    const request = fieldContext.getStore();
    if (!request) return;
    request.pending = (request.pending || 0) + 1;
  });
  db.on('query-response', (_response, query) => {
    const request = fieldContext.getStore();
    if (!request) return;
    emit({ event: 'database_operation', outcome: 'succeeded', operation: request.operation || 'field_query', requestId: request.requestId });
  });
  db.on('query-error', (error) => {
    const request = fieldContext.getStore();
    if (request) logDatabaseError(error, { operation: request.operation || 'field_query' });
  });
}

module.exports = { logDatabaseError, classifyDatabaseError, fieldRequest, monitorFieldDatabase, withDatabaseOperation };
