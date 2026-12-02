const session = require('express-session');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const DAY = 86_400_000;

// Express keeps authentication secrets on the server. Browsers receive only a signed session ID.
class PostgresSessions extends session.Store {
  constructor(db) {
    super();
    this.db = db;
  }
  get(id, done) {
    this.db.query('SELECT data FROM field_app.session WHERE sid = $1 AND expires_at > now()', [id])
      .then(result => done(null, result.rows[0]?.data), done);
  }
  set(id, data, done) {
    this.db.query(
      `INSERT INTO field_app.session (sid, data, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (sid) DO UPDATE SET data = EXCLUDED.data, expires_at = EXCLUDED.expires_at`,
      [id, data, data.cookie.expires || new Date(Date.now() + 15 * 60_000)]
    ).then(() => done?.(), done);
  }
  destroy(id, done) {
    this.db.query('DELETE FROM field_app.session WHERE sid = $1', [id]).then(() => done?.(), done);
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

  const store = new PostgresSessions(db);
  const wrap = (method, req) => new Promise((resolve, reject) => req.session[method](error => error ? reject(error) : resolve()));
  const stateMatches = (candidate, expected) => {
    if (typeof candidate !== 'string') return false;
    const bytes = Buffer.from(candidate);
    const reference = Buffer.from(expected);
    return bytes.length === reference.length && timingSafeEqual(bytes, reference);
  };
  const random = () => randomBytes(32).toString('base64url');
  const cookieSettings = { httpOnly: true, secure, sameSite: 'lax' };
  const sessions = (kind, path) => session({
    name: 'srca.' + kind, secret: SESSION_SECRET, store, resave: false, saveUninitialized: false,
    cookie: { ...cookieSettings, path, maxAge: 15 * 60_000 }
  });

  // Same-origin checks protect cookie-authenticated writes, including sync and review.
  function sameOrigin(req, res, next) {
    if (req.get('origin') !== origin) return res.sendStatus(403);
    next();
  }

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

  async function staffMember(subject, kind) {
    const { rows } = await db.query(
      'SELECT subject, display_name, field_access, admin_access FROM field_app.staff WHERE subject = $1 AND active',
      [subject]
    );
    const staff = rows[0];
    return staff?.[kind === 'field' ? 'field_access' : 'admin_access'] ? staff : null;
  }

  // Keep foreground and background sync from rotating the same refresh token concurrently.
  async function refreshSession(req) {
    const client = await db.connect();
    const sid = req.sessionID;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query('SELECT data FROM field_app.session WHERE sid = $1 AND expires_at > now() FOR UPDATE', [sid]);
      const data = rows[0]?.data;
      if (!data?.identity) {
        await client.query('COMMIT');
        return false;
      }
      if (data.identity.accessUntil <= Date.now()) {
        const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: data.identity.refreshToken });
        if (!tokens) {
          await client.query('DELETE FROM field_app.session WHERE sid = $1', [sid]);
          await client.query('COMMIT');
          return false;
        }
        data.identity.accessUntil = Date.now() + Math.max(1, tokens.expires_in - 30) * 1000;
        data.identity.refreshToken = tokens.refresh_token || data.identity.refreshToken;
        await client.query('UPDATE field_app.session SET data = $2 WHERE sid = $1', [sid, data]);
      }
      await client.query('COMMIT');
      // Prevent express-session from overwriting a freshly rotated token with stale request state.
      req.session = null;
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  function attach(router, kind, prefix) {
    const maxAge = kind === 'field' ? 90 * DAY : 8 * 60 * 60_000;
    const callback = origin + prefix + '/auth/callback';
    router.use(sessions(kind, prefix + '/'));
    router.get('/login', async (req, res) => {
      await wrap('regenerate', req);
      const state = random();
      const verifier = random();
      req.session.oauth = { state, verifier };
      await wrap('save', req);
      const url = new URL('/oauth2/authorize', provider);
      url.search = new URLSearchParams({
        response_type: 'code', client_id: COGNITO_CLIENT_ID, redirect_uri: callback,
        scope: 'openid', state, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), prompt: 'login',
      });
      res.redirect(url.toString());
    });
    router.post('/logout', sameOrigin, async (req, res) => {
      await wrap('destroy', req);
      res.clearCookie('srca.' + kind, { ...cookieSettings, path: prefix + '/' });
      res.sendStatus(204);
    });
    router.get('/auth/callback', async (req, res) => {
      const flow = req.session.oauth;
      const { state, code } = req.query;
      if (!flow || !stateMatches(state, flow.state) || typeof code !== 'string') {
        return res.status(400).send('Sign-in could not be verified. Start again from the sign-in link.');
      }
      await wrap('regenerate', req);
      const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: flow.verifier });
      if (!tokens?.refresh_token) return res.status(401).send('Sign-in expired. Please try again.');
      const info = await fetch(provider + '/oauth2/userInfo', {
        headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(12_000),
      });
      if (!info.ok) return res.sendStatus(401);
      const staff = await staffMember((await info.json()).sub, kind);
      if (!staff) return res.sendStatus(403);
      req.session.identity = {
        subject: staff.subject, kind, refreshToken: tokens.refresh_token,
        accessUntil: Date.now() + Math.max(1, tokens.expires_in - 30) * 1000,
      };
      req.session.cookie.maxAge = maxAge;
      await wrap('save', req);
      res.redirect(prefix + '/');
    });
    return async (req, res, next) => {
      const identity = req.session.identity;
      if (identity?.kind !== kind) {
        if (kind === 'admin' && req.method === 'GET' && req.accepts(['html','json']) === 'html') return res.redirect(prefix + '/login');
        return res.sendStatus(401);
      }
      const staff = await staffMember(identity.subject, kind);
      if (!staff) return res.sendStatus(403);
      if (identity.accessUntil <= Date.now() && !await refreshSession(req)) {
        if (kind === 'admin' && req.method === 'GET' && req.accepts(['html','json']) === 'html') return res.redirect(prefix + '/login');
        return res.sendStatus(401);
      }
      req.staff = staff;
      next();
    };
  }
  return { attach, sameOrigin };
};
