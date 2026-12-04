// Reads database operation events from CloudWatch and summarizes them for the staff reliability dashboard.

const {
  CloudWatchLogsClient,
  StartQueryCommand,
  GetQueryResultsCommand,
  StopQueryCommand,
} = require('@aws-sdk/client-cloudwatch-logs');

const WINDOW_SECONDS = 7 * 24 * 60 * 60;
const CACHE_MS = 60_000;
const QUERY_TIMEOUT_MS = 12_000;
const QUERY = [
  'fields @message',
  '| parse @message /"event":"(?<event>[^\"]+)"/',
  '| parse @message /"outcome":"(?<outcome>[^\"]+)"/',
  '| filter event = "database_operation" or event = "database_error"',
  '| stats count(*) as eventCount by event, outcome',
].join('\n');

let client;
let cached;

function getClient(region) {
  if (!client) client = new CloudWatchLogsClient({ region });
  return client;
}

function readCount(row, fieldName) {
  return Number(row.find(field => field.field === fieldName)?.value || 0);
}

async function runQuery(logs, logGroupName, startTime, endTime) {
  const started = await logs.send(new StartQueryCommand({
    logGroupNames: [logGroupName],
    startTime,
    endTime,
    queryString: QUERY,
    limit: 20,
  }));
  const queryId = started.queryId;
  if (!queryId) throw new Error('CloudWatch did not return a query ID.');

  const stopAt = Date.now() + QUERY_TIMEOUT_MS;
  try {
    while (Date.now() < stopAt) {
      const result = await logs.send(new GetQueryResultsCommand({ queryId }));
      if (result.status === 'Complete') return result.results || [];
      if (['Failed', 'Cancelled', 'Timeout', 'Unknown'].includes(result.status)) {
        throw new Error(`CloudWatch query ended with status ${result.status}.`);
      }
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    throw new Error('CloudWatch query timed out.');
  } catch (error) {
    try { await logs.send(new StopQueryCommand({ queryId })); } catch { /* query may already be complete */ }
    throw error;
  }
}

async function getFieldDatabaseReliability({ logGroupName, region, now = Date.now() }) {
  const endTime = Math.floor(now / 1000);
  const startTime = endTime - WINDOW_SECONDS;
  const cacheKey = `${region}:${logGroupName}:${Math.floor(endTime / 60)}`;
  if (cached?.key === cacheKey && Date.now() - cached.createdAt < CACHE_MS) return cached.value;

  const logs = getClient(region);
  const rows = await runQuery(logs, logGroupName, startTime, endTime);
  let successful = 0;
  let failed = 0;
  for (const row of rows) {
    const event = row.find(field => field.field === 'event')?.value;
    const count = readCount(row, 'eventCount');
    if (event === 'database_operation') successful += count;
    if (event === 'database_error') failed += count;
  }

  const total = successful + failed;
  const failurePercent = total ? failed / total * 100 : null;
  const value = {
    successful,
    failed,
    total,
    successPercent: total ? successful / total * 100 : null,
    failurePercent,
    okrMet: failurePercent !== null && failurePercent < 5,
    startTime: new Date(startTime * 1000).toISOString(),
    endTime: new Date(endTime * 1000).toISOString(),
  };
  cached = { key: cacheKey, createdAt: Date.now(), value };
  return value;
}

module.exports = { getFieldDatabaseReliability };
