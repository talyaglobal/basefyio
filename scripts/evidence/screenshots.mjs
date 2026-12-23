#!/usr/bin/env node
// Captures light and dark dashboard screenshots of one project with the e2e suite's Playwright.
// Run from the repository root:
//   node scripts/evidence/screenshots.mjs --out <dir> [--routes file] [--only name[,name]] [--themes light,dark] [--allow file]
// Nothing is blurred or masked. A page that shows an e-mail address, key or token that is not on the
// allow-list is not saved and the run fails, so only seeded demo data can be published.
// Docs: docs/ops/evidence-pipeline.md.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PATTERNS } from './lib/redact.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
const FILLED_PASSWORD = '\u0000filled-password-field';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(2);
}

/** The e2e package's Playwright; there is deliberately no second copy. */
function loadPlaywright() {
  const req = createRequire(join(ROOT, 'e2e', 'package.json'));
  try {
    return req('@playwright/test');
  } catch {
    fail('@playwright/test is not installed for e2e/. Run: cd e2e && npm ci && npm run install:browsers');
  }
}

/** Same rule as e2e/helpers/api.ts: app.<domain> talks to api.<domain>/api. */
function apiBase(baseURL, env) {
  if (env.E2E_API_URL) return env.E2E_API_URL.replace(/\/$/, '');
  const m = /^(https?:\/\/)app\.(.+)$/.exec(baseURL);
  return m ? `${m[1]}api.${m[2]}/api` : `${baseURL.replace(/\/$/, '')}/api/proxy`;
}

/** The platform's own export file name: <job>-auto-backup-<slug>-<time>.zip. Long, but not a secret. */
const EXPORT_FILE = /^(?:\d{1,9}-)?(?:auto-backup|project-export|pre-restore)-[a-z0-9_-]{1,63}-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z\.zip$/;
/** The address of an app on the developer's own computer, the default site URL of a new project. */
const LOCAL_APP = /^http:\/\/localhost(?::\d{2,5})?\/?$/;

/** Texts of the demo project that look like a host or a token and are neither. The whole text must match. */
export const isHarmlessDemoText = (text) => EXPORT_FILE.test(text.trim()) || LOCAL_APP.test(text.trim());

/**
 * What on a page must not be published. Returns kinds only, never the matched text.
 * `allow` holds exact strings that may appear (for example a demo person's address).
 */
export function findSensitive(texts, allow = [], known = {}) {
  const allowed = new Set(allow);
  const found = new Set();
  const fresh = (re) => new RegExp(re.source, re.flags);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const text of texts) {
    if (text === FILLED_PASSWORD) found.add('filled password field');
    if (text === '\u0000CANVAS') found.add('canvas (its pixels cannot be scanned)');
    if (text === '\u0000FOREIGN_FRAME') found.add('frame from another origin');
    if (text === '\u0000UNREADABLE_FRAME') found.add('frame that cannot be read');
    for (const m of text.match(fresh(PATTERNS.email)) ?? []) {
      if (!/@example\.com$/i.test(m) && !allowed.has(m)) found.add('e-mail address');
    }
    const simple = [
      ['JWT', PATTERNS.jwt],
      ['platform key', PATTERNS.platformKey],
      ['connection string', PATTERNS.postgresUri],
      ['IP address', PATTERNS.ipv4],
      ['IPv6 address', PATTERNS.ipv6],
      ['internal host name', PATTERNS.internalHost],
    ];
    for (const [kind, re] of simple) {
      for (const m of text.match(fresh(re)) ?? []) if (!allowed.has(m)) found.add(kind);
    }
    // The run's own project id and API host, unless allow-listed.
    for (const [kind, vals] of [['project id', known.ids], ['API host', known.hosts]]) {
      for (const v of vals ?? []) if (v && text.includes(v) && !allowed.has(v)) found.add(kind);
    }
    for (const m of text.match(/[A-Za-z0-9_-]{32,}/g) ?? []) {
      if (uuid.test(m) || allowed.has(m)) continue;
      // Any long unbroken token: mixed letters/digits, or mixed case (an all-letter opaque token).
      if ((/[A-Za-z]/.test(m) && /\d/.test(m)) || (/[a-z]/.test(m) && /[A-Z]/.test(m))) found.add('long token-like string');
    }
  }
  return [...found];
}

/** Collected inside one frame: text, form values, open shadow roots, ::before/::after content. */
function collectInFrame() {
  const out = [];
  const walk = (root) => {
    const body = root.body ?? root;
    if (root.body) out.push(root.body.innerText, root.title ?? '');
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        out.push(el.shadowRoot.textContent ?? '');
        walk(el.shadowRoot);
      }
      for (const pseudo of ['::before', '::after']) {
        const c = getComputedStyle(el, pseudo).content;
        if (c && c !== 'none' && c !== 'normal') out.push(c);
      }
      if (el instanceof HTMLInputElement && el.type === 'password') {
        if (el.value) out.push('\u0000FILLED_PASSWORD');
        continue;
      }
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && el.value) out.push(String(el.value));
    }
    return body;
  };
  walk(document);
  return { texts: out, canvases: document.querySelectorAll('canvas').length };
}

/** Everything visible on the page, in every frame. Canvas content cannot be read, so any canvas is reported as such. */
export async function pageTexts(page, appOrigin) {
  const texts = [];
  for (const frame of page.frames()) {
    let r;
    try { r = await frame.evaluate(collectInFrame); } catch { texts.push('\u0000UNREADABLE_FRAME'); continue; }
    texts.push(...r.texts.map((t) => (t === '\u0000FILLED_PASSWORD' ? FILLED_PASSWORD : t)));
    if (r.canvases) texts.push('\u0000CANVAS');
    if (frame !== page.mainFrame()) {
      let origin = '';
      try { origin = new URL(frame.url()).origin; } catch { /* about:blank etc. */ }
      if (frame.url() !== 'about:blank' && origin !== appOrigin) texts.push('\u0000FOREIGN_FRAME');
    }
  }
  return texts;
}

async function resolveProject(env, base) {
  if (env.E2E_PROJECT_ID) return env.E2E_PROJECT_ID;
  const api = apiBase(base, env);
  const post = (p, body, h = {}) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  const login = await post('/auth/login', { email: env.E2E_EMAIL, password: env.E2E_PASSWORD });
  if (!login.ok) fail(`API sign-in failed (${login.status})`);
  const h = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const get = async (p) => (await fetch(api + p, { headers: h })).json();
  const teams = await get('/teams');
  const team = teams.find((t) => t.isPersonal) ?? teams[0];
  const list = await get(`/projects?teamId=${team.id}`);
  const projects = Array.isArray(list) ? list : (list.projects ?? []);
  const name = env.E2E_PROJECT_NAME || 'e2e-nav-v2';
  const p = projects.find((x) => x.name === name && x.status !== 'DELETED');
  if (!p) fail(`no project named ${name}; set E2E_PROJECT_ID. This script never creates a project.`);
  return p.id;
}

async function platformVersion(api) {
  try {
    const v = (await (await fetch(`${api}/health`, { signal: AbortSignal.timeout(15_000) })).json())?.release?.version;
    if (typeof v === 'string') return v;
  } catch { /* fall through */ }
  return JSON.parse(readFileSync(join(ROOT, 'apps', 'platform-api', 'package.json'), 'utf8')).version + ' (from apps/platform-api/package.json; the API did not answer)';
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      routes: { type: 'string' },
      only: { type: 'string' },
      themes: { type: 'string', default: 'light,dark' },
      allow: { type: 'string' },
      pace: { type: 'string', default: '1500' },
    },
  });
  const env = process.env;
  if (!values.out) fail('--out <folder> is required');
  if (!env.E2E_EMAIL || !env.E2E_PASSWORD) fail('E2E_EMAIL and E2E_PASSWORD must be set');
  const baseURL = (env.E2E_BASE_URL || env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const outDir = resolve(values.out);
  const routesFile = resolve(values.routes || join(ROOT, 'scripts', 'evidence', 'screenshot-routes.json'));
  let routes = JSON.parse(readFileSync(routesFile, 'utf8')).routes;
  if (values.only) {
    const want = values.only.split(',');
    routes = routes.filter((r) => want.includes(r.name));
    if (!routes.length) fail('--only matched no route');
  }
  const themes = values.themes.split(',').map((t) => t.trim());
  if (themes.some((t) => !['light', 'dark'].includes(t))) fail('--themes takes light and/or dark');
  const allow = values.allow ? JSON.parse(readFileSync(resolve(values.allow), 'utf8')) : [];
  if (env.EVIDENCE_ALLOW_TEXT) allow.push(...env.EVIDENCE_ALLOW_TEXT.split(',').map((s) => s.trim()).filter(Boolean));

  const projectId = await resolveProject(env, baseURL);
  const version = await platformVersion(apiBase(baseURL, env));
  // The run's own identifiers: never publishable unless the allow-list names them.
  const apiHost = (() => { try { return new URL(apiBase(baseURL, env)).host; } catch { return ''; } })();
  const known = { ids: [projectId], hosts: [apiHost] };
  const { chromium } = loadPlaywright();
  mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch();
  const quiet = () => {
    // Same quiet switches as the e2e suite: no tour popover, no "What's New" card.
    try {
      window.localStorage.setItem('basefyio_tours_auto', 'off');
      window.localStorage.setItem('basefyio_changelog_popup_dismissed', '2999-12-31');
    } catch { /* storage unavailable */ }
  };
  // Sign in once through the real page; the state stays in memory (it holds tokens, so it is never written).
  const signIn = await browser.newContext({ baseURL, viewport: VIEWPORT });
  await signIn.addInitScript(quiet);
  const lp = await signIn.newPage();
  await lp.goto('/login');
  await lp.locator('input[type="email"], input[name="email"]').first().fill(env.E2E_EMAIL);
  await lp.locator('input[type="password"]').first().fill(env.E2E_PASSWORD);
  await lp.getByRole('button', { name: /^sign in$/i }).first().click();
  await lp.waitForURL(/\/dashboard/, { timeout: 45_000 });
  console.log('signed in');
  const state = await signIn.storageState();
  await signIn.close();

  const shots = [];
  const refused = [];
  for (const theme of themes) {
    const ctx = await browser.newContext({
      baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: SCALE,
      colorScheme: theme,
      storageState: state,
    });
    await ctx.addInitScript(quiet);
    await ctx.addInitScript((t) => { try { window.localStorage.setItem('theme', t); } catch { /* ignore */ } }, theme);
    const page = await ctx.newPage();
    for (const r of routes) {
      const target = r.path.replace('{projectId}', projectId);
      await page.goto(target, { waitUntil: 'networkidle' }).catch(() => {});
      await sleep(1200);
      const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
      if (isDark !== (theme === 'dark')) { refused.push(`${r.name} ${theme}: the page did not switch theme`); continue; }
      if (/\/login/.test(page.url())) { refused.push(`${r.name} ${theme}: redirected to the sign-in page`); continue; }
      const appOrigin = new URL(baseURL).origin;
      let kinds = findSensitive(await pageTexts(page, appOrigin), allow, known);
      if (kinds.length) { refused.push(`${r.name} ${theme}: page shows ${kinds.join(', ')} that is not on the allow-list`); continue; }
      kinds = findSensitive(await pageTexts(page, appOrigin), allow, known);
      if (kinds.length) { refused.push(`${r.name} ${theme}: page changed before capture and shows ${kinds.join(', ')}`); continue; }
      const buf = await page.screenshot({ type: 'png' });
      kinds = findSensitive(await pageTexts(page, appOrigin), allow, known);
      if (kinds.length) { refused.push(`${r.name} ${theme}: page changed during capture and shows ${kinds.join(', ')}`); continue; }
      const file = `${r.name}-${theme}.png`;
      writeFileSync(join(outDir, file), buf);
      shots.push({
        route: r.path,
        name: r.name,
        theme,
        viewport: `${VIEWPORT.width}x${VIEWPORT.height}@${SCALE}x`,
        file,
        capturedAt: new Date().toISOString(),
        platformVersion: version,
      });
      console.log(`captured ${file}`);
      await sleep(Number(values.pace) || 0);
    }
    await ctx.close();
  }
  await browser.close();
  writeFileSync(
    join(outDir, 'manifest.json'),
    JSON.stringify({ generatedBy: 'scripts/evidence/screenshots.mjs', baseHost: new URL(baseURL).host, shots }, null, 2) + '\n',
  );
  for (const m of refused) console.error(`REFUSED  ${m}`);
  if (refused.length) {
    console.error(`${refused.length} capture(s) refused; ${shots.length} saved`);
    process.exit(1);
  }
  console.log(`${shots.length} screenshot(s) written to ${outDir}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => { console.error(`error: ${e?.message ? String(e.message).split('\n')[0] : 'unexpected failure'}`); process.exit(2); });
}
