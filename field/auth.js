// Handles field staff Cognito sign-in, session cookies, and checks that protect authenticated requests.

const session = require('express-session');
const query = require('./query');
const monitoredTransaction = require('./monitoredTransaction');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const DAY = 86_400_000;

// Express keeps authentication secrets on the server. Browsers receive only a signed session ID.
class PostgresSessions extends session.Store {
  constructor(db) {
    super();
    this.db = db;
  }
  get(id, done) {
    query(this.db, 'SELECT data FROM field_app.session WHERE sid = $1 AND expires_at > now()', [id])
      .then(result => done(null, result.rows[0]?.data), done);
  }
  set(id, data, done) {
    query(this.db,
      `INSERT INTO field_app.session (sid, data, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (sid) DO UPDATE SET data = EXCLUDED.data, expires_at = EXCLUDED.expires_at`,
      [id, data, data.cookie.expires || new Date(Date.now() + 15 * 60_000)]
    ).then(() => done?.(), done);
  }
  destroy(id, done) {
    query(this.db, 'DELETE FROM field_app.session WHERE sid = $1', [id]).then(() => done?.(), done);
  }
}

module.exports = function createAuth(db, env) {
  const { SESSION_SECRET, COGNITO_DOMAIN, COGNITO_CLIENT_ID, COGNITO_CLIENT_SECRET, APP_ORIGIN } = env;
  if (!SESSION_SECRET || SESSION_SECRET.length < 32 || !COGNITO_DOMAIN || !COGNITO_CLIENT_ID || !APP_ORIGIN) {
    throw new Error('Configure APP_ORIGIN, COGNITO_DOMAIN, COGNITO_CLIENT_ID and a 32+ character SESSION_SECRET.');
  }
  const origin = new URL(APP_ORIGIN).origin;
  const provider = new URL(COGNITO_DOMAIN).origin;
  const secure = origin.startsWith('https:');
  if ((!secure && (env.NODE_ENV === 'production' || new URL(origin).hostname !== 'localhost')) ||
      !provider.startsWith('https:')) throw new Error('HTTPS is required outside localhost.');

  const wrap = (method, req) => new Promise((resolve, reject) => req.session[method](error => error ? reject(error) : resolve()));
  const stateMatches = (candidate, expected) => {
    if (typeof candidate !== 'string') return false;
    const bytes = Buffer.from(candidate);
    const reference = Buffer.from(expected);
    return bytes.length === reference.length && timingSafeEqual(bytes, reference);
  };
  const random = () => randomBytes(32).toString('base64url');
  const safeReturnTo = (value, prefix) => {
    if (typeof value !== 'string' || value.startsWith('//')) return null;
    try {
      const target = new URL(value, origin);
      if (target.origin !== origin ||
          (target.pathname !== prefix && !target.pathname.startsWith(prefix + '/'))) return null;
      const pathname = target.pathname === prefix ? prefix + '/' : target.pathname;
      return pathname + target.search + target.hash;
    } catch {
      return null;
    }
  };
  const cookieSettings = { httpOnly: true, secure, sameSite: 'lax' };
  // express-session sets a session generator on the store for each middleware.
  // Use distinct store instances so each generator keeps its own cookie path.
  const sessions = (path, name) => session({
    name, secret: SESSION_SECRET, store: new PostgresSessions(db), resave: false, saveUninitialized: false,
    cookie: { ...cookieSettings, path, maxAge: 15 * 60_000 }
  });

  // Same-origin checks protect cookie-authenticated writes, including sync and review.
  // Require field mutations to come from the configured application origin.
  function sameOrigin(req, res, next) {
    if (req.get('origin') !== origin) return res.sendStatus(403);
    next();
  }

  // Exchange authorization codes or refresh tokens through the Cognito token endpoint.
  async function tokenRequest(values) {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (COGNITO_CLIENT_SECRET) {
      headers.Authorization = 'Basic ' + Buffer.from(COGNITO_CLIENT_ID + ':' + COGNITO_CLIENT_SECRET).toString('base64');
    }
    const response = await fetch(provider + '/oauth2/token', {
      method: 'POST', headers,
      body: new URLSearchParams({ client_id: COGNITO_CLIENT_ID, ...values }),
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 400 || response.status === 401) return null;
    if (!response.ok) throw new Error('Identity provider is temporarily unavailable.');
    return response.json();
  }

  // Resolve the identity provider subject to an employee and check access for the requested workspace.
  async function staffMember(subject, kind) {
    const { rows } = await query(db,
      `SELECT e.cognito_sub AS subject, e.field_access, e.account_status, LOWER(TRIM(e.admin_role)) AS admin_role,
              COALESCE(NULLIF(e.field_display_name, ''),
                NULLIF(TRIM(CONCAT_WS(' ', e.emp_first_name, e.emp_last_name)), ''), e.emp_username) AS display_name
       FROM public.employees e
       WHERE e.cognito_sub = $1 AND e.field_active`,
      [subject]
    );
    const staff = rows[0];
    return staff?.account_status === 'approved' &&
      (kind === 'field' ? staff.field_access : staff.admin_role === 'admin') ? staff : null;
  }

  // Keep foreground and background sync from rotating the same refresh token concurrently.
  // Renew the server session when possible and recheck access before using it for the request.
  async function refreshSession(req) {
    const sid = req.sessionID;
    const refreshed = await monitoredTransaction(db, async client => {
      const { rows } = await query(client, 'SELECT data FROM field_app.session WHERE sid = $1 AND expires_at > now() FOR UPDATE', [sid]);
      const data = rows[0]?.data;
      if (!data?.identity) return false;
      if (data.identity.accessUntil <= Date.now()) {
        const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: data.identity.refreshToken });
        if (!tokens) {
          await query(client, 'DELETE FROM field_app.session WHERE sid = $1', [sid]);
          return false;
        }
        data.identity.accessUntil = Date.now() + Math.max(1, tokens.expires_in - 30) * 1000;
        data.identity.refreshToken = tokens.refresh_token || data.identity.refreshToken;
        await query(client, 'UPDATE field_app.session SET data = $2 WHERE sid = $1', [sid, data]);
      }
      return true;
    }, 'refresh_field_session');
    // Prevent express-session from overwriting a freshly rotated token with stale request state.
    if (refreshed) req.session = null;
    return refreshed;
  }

  // Mount the login, callback, and session behavior on the router for this staff area.
  function attach(router, kind, prefix, options = {}) {
    const maxAge = kind === 'field' ? 90 * DAY : 8 * 60 * 60_000;
    const sessionName = options.sessionName || 'srca.' + kind;
    const callback = origin + prefix + '/auth/callback';
    const renderFieldSignIn = (res, returnTo, loginError = '') =>
      res.set('Cache-Control', 'no-store').render('admin/login.ejs', {
        loginError,
        signInConfigured: true,
        workspace: 'Field workspace',
        signInUrl: prefix + '/auth/login?returnTo=' + encodeURIComponent(returnTo),
      });
    router.use(sessions(prefix, sessionName));
    if (kind === 'field') {
      router.get('/login', (req, res) => {
        const returnTo = safeReturnTo(req.query.returnTo, prefix) || prefix + '/';
        return renderFieldSignIn(res, returnTo);
      });
    }
    router.get(kind === 'field' ? '/auth/login' : '/login', async (req, res) => {
      const workspaceSwitch = kind === 'field' && req.query.workspaceSwitch === '1';
      if (workspaceSwitch && req.session.identity?.kind === 'field') return res.redirect(prefix + '/');
      await wrap('regenerate', req);
      const state = random();
      const verifier = random();
      req.session.oauth = {
        state, verifier,
        returnTo: workspaceSwitch ? prefix + '/' : safeReturnTo(req.query.returnTo, prefix) || prefix + '/',
      };
      await wrap('save', req);
      const url = new URL('/oauth2/authorize', provider);
      url.search = new URLSearchParams({
        response_type: 'code', client_id: COGNITO_CLIENT_ID, redirect_uri: callback,
        scope: 'openid', state, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      // A workspace switch can reuse the hosted sign-in session across both apps.
      if (!workspaceSwitch) url.searchParams.set('prompt', 'login');
      res.redirect(url.toString());
    });
    router.post('/logout', sameOrigin, async (req, res) => {
      await wrap('destroy', req);
      res.clearCookie(sessionName, { ...cookieSettings, path: prefix });
      res.sendStatus(204);
    });
    // Validate the login round trip before saving the authenticated staff profile.
    router.get('/auth/callback', async (req, res) => {
      const flow = req.session.oauth;
      const { state, code } = req.query;
      if (!flow || !stateMatches(state, flow.state) || typeof code !== 'string') {
        if (kind === 'field') {
          const reason = !flow ? 'session_missing' : !stateMatches(state, flow.state)
            ? 'state_mismatch' : 'authorization_code_missing';
          console.warn('Field sign-in callback rejected:', reason);
          const message = reason === 'authorization_code_missing'
            ? 'AWS did not complete sign-in. Please start again below.'
            : 'This sign-in session could not be verified. Start again below in this tab.';
          return renderFieldSignIn(res.status(400), prefix + '/', message);
        }
        return res.status(400).send('Sign-in could not be verified. Start again from the sign-in link.');
      }
      const returnTo = safeReturnTo(flow.returnTo, prefix) || prefix + '/';
      await wrap('regenerate', req);
      const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: flow.verifier });
      if (!tokens?.refresh_token) {
        if (kind === 'field') {
          return renderFieldSignIn(res.status(401), returnTo, 'AWS sign-in could not be completed. Please try again.');
        }
        return res.status(401).send('Sign-in expired. Please try again.');
      }
      const info = await fetch(provider + '/oauth2/userInfo', {
        headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(12_000),
      });
      if (!info.ok) return res.sendStatus(401);
      const staff = await staffMember((await info.json()).sub, kind);
      if (!staff) {
        if (kind === 'field') {
          return renderFieldSignIn(res.status(403), returnTo, 'Your account does not have field access. Contact your administrator.');
        }
        return res.sendStatus(403);
      }
      req.session.identity = {
        subject: staff.subject, kind, refreshToken: tokens.refresh_token,
        accessUntil: Date.now() + Math.max(1, tokens.expires_in - 30) * 1000,
      };
      req.session.cookie.maxAge = maxAge;
      await wrap('save', req);
      res.redirect(returnTo);
    });
    return async (req, res, next) => {
      const identity = req.session.identity;
      if (identity?.kind !== kind) {
        if (req.method === 'GET' && req.accepts(['html','json']) === 'html' && !req.baseUrl.endsWith('/api')) {
          const returnTo = safeReturnTo(req.originalUrl, prefix) || prefix + '/';
          return res.redirect(prefix + '/login?returnTo=' + encodeURIComponent(returnTo));
        }
        return res.sendStatus(401);
      }
      const staff = await staffMember(identity.subject, kind);
      if (!staff) return res.sendStatus(403);
      const sessionUntil = req.session.cookie.expires?.getTime();
      if (identity.accessUntil <= Date.now() && !await refreshSession(req)) {
        if (req.method === 'GET' && req.accepts(['html','json']) === 'html' && !req.baseUrl.endsWith('/api')) {
          const returnTo = safeReturnTo(req.originalUrl, prefix) || prefix + '/';
          return res.redirect(prefix + '/login?returnTo=' + encodeURIComponent(returnTo));
        }
        return res.sendStatus(401);
      }
      req.staff = staff;
      req.fieldSessionUntil = sessionUntil;
      next();
    };
  }
  return { attach, sameOrigin };
};
