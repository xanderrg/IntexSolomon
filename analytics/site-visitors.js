// Counts visits for the staff dashboard. Keeps the public request path separate from aggregation and handles unavailable analytics storage.

const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const {
  CloudWatchClient,
  PutMetricDataCommand,
  GetMetricDataCommand,
} = require('@aws-sdk/client-cloudwatch');

const NAMESPACE = 'SRCA/PublicSite';
const METRIC_NAME = 'DailyUniqueBrowsers';
const COOKIE_NAME = 'srca_visitor';
const COOKIE_MAX_AGE = 180 * 24 * 60 * 60;
const CACHE_MS = 60_000;
const PERIODS = {
  today: { label: 'Today', stepSeconds: 3600 },
  '7d': { label: 'Last 7 days', stepSeconds: 86400, days: 7 },
  '30d': { label: 'Last 30 days', stepSeconds: 86400, days: 30 },
  '6mo': { label: 'Last 6 months', stepSeconds: 86400, months: 6 },
};
const BOT_PATTERN = /bot|crawler|spider|headless|lighthouse|preview|monitor|uptime/i;
let cache = new Map();

function createSiteVisitorAnalytics({ secret, region, environment = 'production' }) {
  const cloudWatch = new CloudWatchClient({ region });
  const dimensions = [{ Name: 'Environment', Value: environment }];

  // Validate the signature before trusting visitor state from a browser cookie.
  function verifyCookie(value) {
    if (typeof value !== 'string') return null;
    const match = /^v1\.([0-9a-f-]{36})\.(\d{4}-\d{2}-\d{2})\.([A-Za-z0-9_-]+)$/.exec(value);
    if (!match) return null;
    const [, visitorId, lastCountedDay, suppliedSignature] = match;
    const expected = createHmac('sha256', secret).update(`${visitorId}.${lastCountedDay}`).digest();
    let supplied;
    try { supplied = Buffer.from(suppliedSignature, 'base64url'); } catch { return null; }
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    return { visitorId, lastCountedDay };
  }

  // Encode the visitor ID and last counted day with a signature the server can verify later.
  function signedCookie(visitorId, lastCountedDay) {
    const payload = `v1.${visitorId}.${lastCountedDay}`;
    const signature = createHmac('sha256', secret).update(`${visitorId}.${lastCountedDay}`).digest('base64url');
    return `${payload}.${signature}`;
  }

  // Record qualifying page visits without making a metrics service call part of rendering the page.
  function visitorMiddleware(req, res, next) {
    const urlPath = req.path || '/';
    const excluded = ['/admin', '/fieldapp', '/api', '/reports-file']
      .some(prefix => urlPath === prefix || urlPath.startsWith(prefix + '/'));
    const userAgent = req.get('user-agent') || '';
    if (req.method !== 'GET' || excluded || !req.accepts('html') || BOT_PATTERN.test(userAgent)) return next();

    const today = new Date().toISOString().slice(0, 10);
    const cookieHeader = req.get('cookie') || '';
    const rawCookie = cookieHeader.split(';').map(part => part.trim())
      .find(part => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
    const current = verifyCookie(rawCookie);
    const visitorId = current?.visitorId || randomUUID();
    const shouldCount = current?.lastCountedDay !== today;
    const nextCookie = signedCookie(visitorId, today);
    const secure = req.secure || process.env.APP_ORIGIN?.startsWith('https:');
    const cookie = `${COOKIE_NAME}=${nextCookie}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
    res.append('Set-Cookie', cookie);

    if (shouldCount) {
      res.once('finish', () => {
        const contentType = String(res.getHeader('content-type') || '');
        if (res.statusCode < 200 || res.statusCode >= 300 || !contentType.includes('text/html')) return;
        cloudWatch.send(new PutMetricDataCommand({
          Namespace: NAMESPACE,
          MetricData: [{
            MetricName: METRIC_NAME,
            Dimensions: dimensions,
            Timestamp: new Date(),
            Value: 1,
            Unit: 'Count',
          }],
        })).catch(error => console.error('Public visitor metric publish failed:', error.name || 'CloudWatchError'));
      });
    }
    next();
  }

  // Turn the selected dashboard period into the date range used by the metrics query.
  function rangeFor(period, now = new Date()) {
    const config = PERIODS[period] || PERIODS['7d'];
    const end = new Date(now);
    let start;
    if (period === 'today') {
      start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
    } else if (config.months) {
      const targetMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - config.months, 1));
      const targetMonthEnd = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0));
      const day = Math.min(end.getUTCDate(), targetMonthEnd.getUTCDate());
      start = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth(), day));
    } else {
      start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
      start.setUTCDate(start.getUTCDate() - config.days + 1);
    }
    return { config, start, end };
  }

  // Read the CloudWatch metric and prepare the points used by the dashboard.
  async function getVisitorSeries(period = '7d', now = new Date()) {
    if (!Object.hasOwn(PERIODS, period)) period = '7d';
    const { config, start, end } = rangeFor(period, now);
    const cacheKey = `${period}:${environment}:${Math.floor(end.getTime() / 60_000)}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < CACHE_MS) return cached.value;

    const result = await cloudWatch.send(new GetMetricDataCommand({
      StartTime: start,
      EndTime: end,
      ScanBy: 'TimestampAscending',
      MetricDataQueries: [{
        Id: 'dailyuniquebrowsers',
        ReturnData: true,
        MetricStat: {
          Metric: { Namespace: NAMESPACE, MetricName: METRIC_NAME, Dimensions: dimensions },
          Period: config.stepSeconds,
          Stat: 'Sum',
        },
      }],
    }));
    const metric = result.MetricDataResults?.[0];
    if (metric?.StatusCode && !['Complete', 'PartialData'].includes(metric.StatusCode)) {
      throw new Error(`CloudWatch metric query status: ${metric.StatusCode}`);
    }
    const raw = new Map();
    (metric?.Timestamps || []).forEach((timestamp, index) => {
      const stepMs = config.stepSeconds * 1000;
      const bucketStart = Math.floor(timestamp.getTime() / stepMs) * stepMs;
      raw.set(bucketStart, Number(metric.Values?.[index] || 0));
    });

    const firstObserved = raw.size ? Math.min(...raw.keys()) : null;
    const buckets = [];
    const stepMs = config.stepSeconds * 1000;
    const alignedStart = Math.floor(start.getTime() / stepMs) * stepMs;
    for (let time = alignedStart; time < end.getTime(); time += stepMs) {
      if (firstObserved !== null && time < firstObserved) continue;
      const date = new Date(time);
      buckets.push({
        timestamp: time,
        label: period === 'today'
          ? `${String(date.getUTCHours()).padStart(2, '0')}:00 UTC`
          : date.toISOString().slice(5, 10),
        value: raw.get(Math.floor(time / stepMs) * stepMs) || 0,
      });
    }
    const value = {
      period,
      label: config.label,
      buckets,
      total: buckets.reduce((sum, bucket) => sum + bucket.value, 0),
      hasData: firstObserved !== null,
      trackingSince: firstObserved === null ? null : new Date(firstObserved).toISOString(),
    };
    cache.set(cacheKey, { createdAt: Date.now(), value });
    return value;
  }

  return { visitorMiddleware, getVisitorSeries };
}

module.exports = { createSiteVisitorAnalytics, visitorPeriods: PERIODS };
