// Admin panel backend: one password, editable site links (token CA, X, GitHub).
//
// The password is never stored in plain text: data/admin.json holds a salted scrypt hash
// (set it with `npm run admin-password -- "<password>"`, or ADMIN_PASSWORD on first start).
// A successful login gets a random session id in an HttpOnly, SameSite=Strict cookie that is
// only sent to /api/admin. Failed logins are limited per IP.
import { readFileSync, writeFileSync, existsSync, renameSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 12 * 60 * 60_000;
const FAIL_WINDOW_MS = 15 * 60_000, MAX_FAILS = 5;
export const SITE_DEFAULTS = { tokenAddress: '', x: '', github: '' };

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize('NFKC'), salt, 32, SCRYPT);
  return { algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('hex'), hash: hash.toString('hex'), set_at: new Date().toISOString() };
}
function checkPassword(password, rec) {
  const got = scryptSync(String(password).normalize('NFKC'), Buffer.from(rec.salt, 'hex'), 32, { N: rec.N, r: rec.r, p: rec.p, maxmem: SCRYPT.maxmem });
  return timingSafeEqual(got, Buffer.from(rec.hash, 'hex'));
}
const writeAtomic = (file, text) => { writeFileSync(file + '.tmp', text); renameSync(file + '.tmp', file); };

// ---------- validation of the editable links ----------
function cleanUrl(v, hosts, label) {
  v = String(v ?? '').trim();
  if (!v) return '';
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  let u;
  try { u = new URL(v); } catch { throw new Error(`${label} is not a valid link`); }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (u.protocol !== 'https:' || !hosts.includes(host)) throw new Error(`${label} must be an https link on ${hosts[0]}`);
  if (u.pathname.replace(/\/+$/, '') === '') throw new Error(`${label} needs the account or repository, e.g. https://${hosts[0]}/yourname`);
  u.hash = '';
  return u.toString().replace(/\/$/, '');
}
export function cleanSite(input) {
  const ca = String(input.tokenAddress ?? '').trim();
  if (ca && !/^0x[0-9a-fA-F]{40}$/.test(ca)) throw new Error('The contract address must be 0x followed by 40 hex characters (a Robinhood Chain / EVM address)');
  return { tokenAddress: ca, x: cleanUrl(input.x, ['x.com', 'twitter.com'], 'The X link'), github: cleanUrl(input.github, ['github.com'], 'The GitHub link') };
}

export function createAdmin({ dataDir, env, log, HttpError, send, readJson, clientIp }) {
  const passFile = join(dataDir, 'admin.json'), siteFile = join(dataDir, 'site.json'), auditFile = join(dataDir, 'admin-log.jsonl');
  if (!existsSync(passFile) && env.ADMIN_PASSWORD) {
    writeAtomic(passFile, JSON.stringify(hashPassword(env.ADMIN_PASSWORD), null, 2));
    log('admin password set from ADMIN_PASSWORD (stored as a scrypt hash; you can remove the variable now)');
  }
  const passRec = () => (existsSync(passFile) ? JSON.parse(readFileSync(passFile, 'utf8')) : null);
  if (!passRec()) log('admin panel is off: run `npm run admin-password -- "<password>"` to turn it on');

  let site = { ...SITE_DEFAULTS, updated_at: null };
  if (existsSync(siteFile)) { try { site = { ...site, ...JSON.parse(readFileSync(siteFile, 'utf8')) }; } catch { log('data/site.json is unreadable; using empty links'); } }

  const sessions = new Map();   // sha256(session id) -> expiry
  const fails = new Map();      // ip -> { n, reset }
  setInterval(() => { const now = Date.now(); for (const [k, v] of sessions) if (v < now) sessions.delete(k); for (const [k, v] of fails) if (v.reset < now) fails.delete(k); }, 60_000).unref();

  const sid = (req) => (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('qz_admin='))?.slice(9) || '';
  const key = (s) => createHash('sha256').update(s).digest('hex');
  const authed = (req) => { const s = sid(req); if (!/^[0-9a-f]{64}$/.test(s)) return false; const exp = sessions.get(key(s)); return !!exp && exp > Date.now(); };
  const secure = (req) => (env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https') || /^https:/.test(env.PUBLIC_URL || '');
  const cookie = (req, value, maxAge) => `qz_admin=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;
  const reply = (res, status, body, headers = {}) => send(res, status, body, { 'access-control-allow-origin': 'null', 'x-frame-options': 'DENY', ...headers });
  const ipTag = (ip) => createHash('sha256').update('qz-admin' + ip).digest('hex').slice(0, 12);

  // writes must come from this site's own pages, as JSON
  function guardWrite(req) {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-site request refused');
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Send JSON');
  }

  return {
    publicSite: () => ({ tokenAddress: site.tokenAddress, x: site.x, github: site.github, updated_at: site.updated_at }),

    async handle(req, res, p) {
      const m = req.method, ip = clientIp(req);
      if (p === '/api/admin/me' && m === 'GET') return reply(res, 200, { enabled: !!passRec(), authed: authed(req), site: this.publicSite() });

      if (p === '/api/admin/login' && m === 'POST') {
        guardWrite(req);
        const rec = passRec();
        if (!rec) throw new HttpError(503, 'The admin panel has no password yet. On the server run: npm run admin-password -- "<password>"');
        const f = fails.get(ip);
        if (f && f.reset > Date.now() && f.n >= MAX_FAILS) throw new HttpError(429, `Too many wrong passwords. Try again in ${Math.ceil((f.reset - Date.now()) / 60_000)} minutes.`);
        const { password } = await readJson(req, 4096);
        if (typeof password !== 'string' || !password || password.length > 256 || !checkPassword(password, rec)) {
          const cur = f && f.reset > Date.now() ? f : { n: 0, reset: Date.now() + FAIL_WINDOW_MS };
          cur.n++; fails.set(ip, cur);
          log(`admin: wrong password from ${ipTag(ip)} (${cur.n}/${MAX_FAILS})`);
          await new Promise((r) => setTimeout(r, 400));
          throw new HttpError(401, cur.n >= MAX_FAILS ? 'Wrong password. Login is locked for 15 minutes.' : `Wrong password (${MAX_FAILS - cur.n} tries left)`);
        }
        fails.delete(ip);
        const s = randomBytes(32).toString('hex');
        sessions.set(key(s), Date.now() + SESSION_MS);
        log(`admin: login from ${ipTag(ip)}`);
        return reply(res, 200, { ok: true }, { 'set-cookie': cookie(req, s, SESSION_MS / 1000) });
      }

      if (p === '/api/admin/logout' && m === 'POST') {
        guardWrite(req);
        sessions.delete(key(sid(req)));
        return reply(res, 200, { ok: true }, { 'set-cookie': cookie(req, '', 0) });
      }

      if (p === '/api/admin/site' && m === 'POST') {
        guardWrite(req);
        if (!authed(req)) throw new HttpError(401, 'Your session ended. Log in again.');
        let next;
        try { next = cleanSite(await readJson(req, 4096)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); }
        const changed = Object.keys(SITE_DEFAULTS).filter((k) => next[k] !== site[k]);
        site = { ...next, updated_at: Date.now() };
        writeAtomic(siteFile, JSON.stringify(site, null, 2));
        appendFileSync(auditFile, JSON.stringify({ at: new Date().toISOString(), by: ipTag(ip), changed, values: next }) + '\n');
        log(`admin: site links updated (${changed.join(', ') || 'no change'})`);
        return reply(res, 200, { ok: true, site: this.publicSite(), changed });
      }
      throw new HttpError(404, 'Unknown admin endpoint');
    },
  };
}
