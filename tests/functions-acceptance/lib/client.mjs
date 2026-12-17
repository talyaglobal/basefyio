// HTTP client for the acceptance suite. Credentials come only from the environment:
//   ACC_API_URL   API base, default https://api.basefyio.com/api
//   ACC_TOKEN     a bf_pat_ API token with functions:read/write + secrets:read/write, or
//   ACC_EMAIL + ACC_PASSWORD (E2E_EMAIL / E2E_PASSWORD are accepted too): a dashboard login
//   ACC_PROJECT   project id (uuid) or name (default e2e-nav-v2, found through the account's teams)
//   ACC_SERVICE_KEY  optional, enables the service-role cases
import { createHash, randomBytes } from 'node:crypto';
import { targz } from './tar.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const API = (process.env.ACC_API_URL || 'https://api.basefyio.com/api').replace(/\/+$/, '');
export const IS_PROD = /^https:\/\/api\.basefyio\.com\b/.test(API);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

let callCount = 0;
export const callsMade = () => callCount;

export class Ctx {
  constructor() {
    this.token = process.env.ACC_TOKEN || '';
    this.projectId = '';
    this.anonKey = '';
    this.serviceKey = process.env.ACC_SERVICE_KEY || '';
    this.deployed = new Map(); // short slug -> last use (for LRU eviction and cleanup)
    this.registry = new Map(); // short slug -> { dir, authMode }
    this.deploys = 0;
    this.maxLive = 0;
  }

  async init() {
    if (!this.token) {
      const email = process.env.ACC_EMAIL || process.env.E2E_EMAIL;
      const password = process.env.ACC_PASSWORD || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('set ACC_TOKEN, or ACC_EMAIL and ACC_PASSWORD (E2E_EMAIL / E2E_PASSWORD)');
      const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
      if (!r.ok) throw new Error(`login failed ${r.status}`);
      this.token = (await r.json()).accessToken;
      this.dashboardToken = this.token;
    }
    const want = process.env.ACC_PROJECT || 'e2e-nav-v2';
    if (/^[0-9a-f-]{36}$/i.test(want)) this.projectId = want;
    else {
      const teams = await this.cp('GET', '/teams');
      const tl = Array.isArray(teams.json) ? teams.json : [];
      for (const t of tl) {
        const l = await this.cp('GET', `/projects?teamId=${t.id}`);
        const arr = Array.isArray(l.json) ? l.json : l.json?.projects ?? [];
        const p = arr.find((x) => x.name === want && x.status !== 'DELETED');
        if (p) { this.projectId = p.id; break; }
      }
      if (!this.projectId) throw new Error(`project ${want} not found`);
    }
    const keys = await this.cp('GET', `/projects/${this.projectId}/api-keys`);
    this.anonKey = keys.json?.anonKey || '';
    if (!this.serviceKey) {
      // A secret key of its own: the project's service key is shown once and masked after, and rotating it would break the fixture.
      const sk = await this.cp('POST', `/projects/${this.projectId}/api-keys/secret`, { name: 'acc-suite' });
      if (sk.json?.key && sk.json?.id) { this.serviceKey = sk.json.key; this.secretKeyId = sk.json.id; }
    }
    if (!this.anonKey) throw new Error(`could not read the anon key (${keys.status})`);
    // The plan allows a fixed number of functions per project (pilot plan: 3) and the project may already hold
    // others (the canary). Keep at most (limit - foreign) acc-* functions alive and evict the least recently used.
    const usage = await this.cp('GET', this.fp('/usage'));
    const limit = Number(usage.json?.limits?.functions) || 3;
    const list = await this.cp('GET', this.fp(''));
    const all = Array.isArray(list.json) ? list.json : list.json?.functions ?? list.json?.items ?? [];
    const foreign = all.filter((f) => !String(f.slug).startsWith('acc-')).length;
    // leftovers of an aborted run
    for (const f of all.filter((f) => String(f.slug).startsWith('acc-'))) await this.cp('DELETE', this.fp(`/${f.slug}`));
    this.maxLive = Math.max(1, limit - foreign);
    return this;
  }

  register(fns) { for (const [n, spec] of Object.entries(fns ?? {})) this.registry.set(n, typeof spec === 'string' ? { dir: n, authMode: spec } : spec); }

  /** Deploy a registered scenario function on first use, evicting the least recently used one when the plan is full. */
  async ensure(short) {
    if (this.deployed.has(short)) { this.deployed.set(short, Date.now()); return; }
    const spec = this.registry.get(short); if (!spec) return; // not a scenario function (for example a missing name on purpose)
    await this.makeRoom();
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await this.deploy(short, spec.dir, { authMode: spec.authMode });
      if (r.status === 409 || r.status === 429) { await sleep(5000); continue; }
      if (r.status >= 300 || r.version?.status !== 'READY') throw new Error(`deploy of acc-${short} failed: ${r.status} ${r.version?.buildLog?.slice(-300) ?? r.text.slice(0, 200)}`);
      return;
    }
    throw new Error(`deploy of acc-${short} kept answering 409/429`);
  }

  async makeRoom() {
    while (this.deployed.size >= this.maxLive) {
      const [oldest] = [...this.deployed.entries()].sort((a, b) => a[1] - b[1])[0];
      await this.remove(oldest);
    }
  }

  /** control plane call with the platform token */
  async cp(method, path, body, headers = {}) {
    const isBuf = Buffer.isBuffer(body);
    const r = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined && !isBuf ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : isBuf ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  }

  fp(path = '') { return `/projects/${this.projectId}/functions${path}`; }

  /** Pack scenarios/<dir> (or an entries array) and deploy it. Returns { status, json, version, ms }. */
  async deploy(slug, source, { authMode = 'key', activate = true } = {}) {
    const entries = Array.isArray(source) ? source : readDir(join(ROOT, 'scenarios', source));
    const body = Buffer.isBuffer(source) ? source : targz(entries);
    const t0 = performance.now();
    const r = await this.cp('POST', this.fp(`/acc-${slug}/deploy?authMode=${authMode}&activate=${activate}`), body, { 'content-type': 'application/gzip' });
    this.deploys++;
    if (r.status < 300) this.deployed.set(slug, Date.now());
    return { ...r, version: r.json?.version, ms: Math.round(performance.now() - t0) };
  }

  async remove(slug) { const r = await this.cp('DELETE', this.fp(`/acc-${slug}`)); this.deployed.delete(slug); return r; }
  async cleanup() {
    for (const s of [...this.deployed.keys()]) await this.remove(s).catch(() => {});
    if (this.secretKeyId) await this.cp('DELETE', `/projects/${this.projectId}/api-keys/secret/${this.secretKeyId}`).catch(() => {});
    if (this._userId) await this.cp('DELETE', `/projects/${this.projectId}/auth/users/${this._userId}`).catch(() => {});
  }

  /**
   * Call /functions/v1/<name>. auth: 'anon' | 'none' | 'service' | {bearer} | {apikey}. scoped: the project-scoped URL
   * /p/<projectId>/functions/v1/<name> (the documented form for a public function called without a key).
   */
  async call(name, { method = 'GET', path = '', query = '', body, headers = {}, auth = 'anon', raw = false, manual = false, timeoutMs = 60_000, scoped = false } = {}) {
    callCount++;
    if (name.startsWith('acc-')) await this.ensure(name.slice(4));
    const h = { ...headers };
    if (auth === 'anon') h.apikey = this.anonKey;
    else if (auth === 'service') h.apikey = this.serviceKey;
    else if (auth && typeof auth === 'object') { if (auth.apikey) h.apikey = auth.apikey; if (auth.bearer) h.authorization = `Bearer ${auth.bearer}`; }
    if (body !== undefined && typeof body === 'object' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) { body = JSON.stringify(body); h['content-type'] ??= 'application/json'; }
    const t0 = performance.now();
    const r = await fetch(`${API}${scoped ? `/p/${this.projectId}` : ''}/functions/v1/${name}${path}${query ? '?' + query : ''}`, { method, headers: h, body, redirect: manual || raw ? 'manual' : 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const ttfb = performance.now() - t0;
    if (raw) return { status: r.status, headers: r.headers, res: r, ttfb, t0 };
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString('utf8');
    let json; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, headers: r.headers, text, json, buf, ms: performance.now() - t0, ttfb, relay: r.headers.get('x-bf-relay-error') === 'true', code: r.headers.get('sb-error-code') };
  }

  /**
   * End-user access token of the fixture project. Anonymous sign-in is off there, so a dedicated
   * test user is created through the control plane (verified, no mail is sent), signed in with the
   * anon key, and deleted again by cleanup(). ACC_USER_TOKEN overrides it. Returns '' when it fails.
   */
  async userToken() {
    if (process.env.ACC_USER_TOKEN) return process.env.ACC_USER_TOKEN;
    if (this._user !== undefined) return this._user;
    this._user = '';
    const email = `acc-suite+${randomBytes(6).toString('hex')}@example.invalid`;
    const password = `Acc-${randomBytes(12).toString('hex')}-1aA`;
    const cr = await this.cp('POST', `/projects/${this.projectId}/auth/users`, { email, password, firstName: 'Acc', lastName: 'Suite' });
    if (cr.status >= 300) return this._user;
    this._userId = cr.json?.id;
    const r = await fetch(`${API}/p/${this.projectId}/rest/v1/auth/signin`, { method: 'POST', headers: { apikey: this.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const j = await r.json().catch(() => ({}));
    this._user = j.accessToken || j.access_token || j.session?.accessToken || '';
    return this._user;
  }
}

function readDir(dir, base = dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...readDir(p, base));
    else out.push({ path: p.slice(base.length + 1), data: readFileSync(p) });
  }
  return out;
}

export function percentiles(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
  return { n: s.length, min: s[0], p50: q(50), p90: q(90), p95: q(95), p99: q(99), max: s[s.length - 1] };
}
