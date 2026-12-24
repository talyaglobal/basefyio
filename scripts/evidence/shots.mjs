#!/usr/bin/env node
// Captures the dashboard screenshots shown on the marketing site (apps/website/public/shots/):
// project overview, table editor and SQL editor of the e2e fixture project, light and dark.
// Run from the repository root (needs e2e/ installed for Playwright and apps/website/ for sharp):
//   SHOTS_EMAIL=... SHOTS_PASSWORD=... SHOTS_PROJECT=todo-app node scripts/evidence/shots.mjs
// (SHOTS_* name the demo account and its sample project; without SHOTS_PROJECT the E2E_* fixture is captured
// and the manifest says so, which keeps the screenshots off the home page hero.)
//   E2E_EMAIL=... E2E_PASSWORD=... node scripts/evidence/shots.mjs [--out apps/website/public/shots] [--themes light,dark]
//
// --locales en,tr picks the dashboard's language (cookie bf_locale); English is the default and stays at the top
// of the output folder, another language goes to <out>/<locale>/. A page whose <html lang> is not that language is
// refused. A language is only worth capturing once the dashboard is translated into it.
//
// Read-only: it opens pages, closes the assistant panel, selects a table and runs one SELECT on
// information_schema. Nothing is blurred or masked. Only the clipped area is published, and every
// piece of text inside that area is scanned first (same rules as screenshots.mjs): a capture that
// shows an e-mail address, key, token, IP or the project id is refused and the run fails.
// Docs: docs/ops/evidence-pipeline.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildManifest, parseLocales, renderedIn, shotFile } from './lib/shots-locales.mjs';
import { findSensitive, isHarmlessDemoText } from './screenshots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
/** The published area: the dashboard header, the navigation and the page, above the sidebar's key card. */
const CLIP = { x: 0, y: 0, width: 1440, height: 660 };
/** Width of the published file in pixels: the site shows it at up to 1104 CSS px, at 2x. */
const OUT_WIDTH = 2208;
const DEMO = Boolean(process.env.SHOTS_PROJECT);
const SQL = DEMO
  ? 'select title, done, created_at\nfrom todos\norder by created_at;'
  : "select table_name, table_type\nfrom information_schema.tables\nwhere table_schema = 'public'\norder by table_name;";
const ACCOUNT = {
  email: process.env.SHOTS_EMAIL || process.env.E2E_EMAIL,
  password: process.env.SHOTS_PASSWORD || process.env.E2E_PASSWORD,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(2);
}

const fromE2e = createRequire(join(ROOT, 'e2e', 'package.json'));
const fromSite = createRequire(join(ROOT, 'apps', 'website', 'package.json'));

function apiBase(baseURL, env) {
  if (env.E2E_API_URL) return env.E2E_API_URL.replace(/\/$/, '');
  const m = /^(https?:\/\/)app\.(.+)$/.exec(baseURL);
  return m ? `${m[1]}api.${m[2]}/api` : `${baseURL.replace(/\/$/, '')}/api/proxy`;
}

async function resolveProject(env, api) {
  const post = (p, body) => fetch(api + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const login = await post('/auth/login', { email: ACCOUNT.email, password: ACCOUNT.password });
  if (!login.ok) fail(`API sign-in failed (${login.status})`);
  const h = { authorization: `Bearer ${(await login.json()).accessToken}` };
  const get = async (p) => (await fetch(api + p, { headers: h })).json();
  const teams = await get('/teams');
  const team = teams.find((t) => t.isPersonal) ?? teams[0];
  const list = await get(`/projects?teamId=${team.id}`);
  const projects = Array.isArray(list) ? list : (list.projects ?? []);
  const name = env.SHOTS_PROJECT || env.E2E_PROJECT_NAME || 'e2e-nav-v2';
  const p = projects.find((x) => x.name === name && x.status !== 'DELETED');
  if (!p) fail(`no project named ${name}. This script never creates a project.`);
  return p.id;
}

/** Text that is drawn inside the clip: own text nodes and form values of visible elements, plus markers for canvases and frames. */
function textsInClip(clip) {
  const out = [];
  const inside = (r) => r.width > 0 && r.height > 0 && r.right > clip.x && r.left < clip.x + clip.width && r.bottom > clip.y && r.top < clip.y + clip.height;
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!inside(r)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (el.tagName === 'CANVAS') out.push('\u0000CANVAS');
    if (el.tagName === 'IFRAME') out.push('\u0000FOREIGN_FRAME');
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
    if (own) out.push(own);
    if ((el instanceof HTMLInputElement && el.type !== 'password') || el instanceof HTMLTextAreaElement) {
      if (el.value) out.push(String(el.value));
    }
    for (const pseudo of ['::before', '::after']) {
      const c = getComputedStyle(el, pseudo).content;
      if (c && c !== 'none' && c !== 'normal') out.push(c);
    }
  }
  return out;
}

/** Scrolls the page's own scroll container (the dashboard scrolls inside its shell) by dy pixels. */
async function scrollMain(page, dy) {
  await page.evaluate((d) => {
    const els = [...document.querySelectorAll('main, div')].filter((e) => e.scrollHeight > e.clientHeight + 40 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY));
    els.sort((x, y) => y.clientWidth * y.clientHeight - x.clientWidth * x.clientHeight);
    (els[0] ?? document.scrollingElement).scrollBy(0, d);
  }, dy);
  await sleep(600);
}

/** The panels beside the page (AI, page guide) would take a third of the picture. */
async function closeSidePanels(page) {
  for (const name of ['Close AI panel', 'Hide the page guide']) {
    const btn = page.getByRole('button', { name });
    if (await btn.count()) await btn.first().click().catch(() => {});
  }
  await sleep(600);
}

/** Per page: what to do after it loads, before the capture. */
const ROUTES = [
  { name: 'overview', path: '' },
  {
    name: 'tables',
    path: '/tables',
    async prepare(page) {
      const row = page.getByText(DEMO ? /^todos$/ : /^vfy530_ite/).first();
      if (await row.count()) await row.click().catch(() => {});
      await sleep(2500);
    },
  },
  // The REST page names the public API address, which is the product's own endpoint (the docs print it too).
  { name: 'rest', path: '/api-explorer', allowApiHost: true, async prepare() { await sleep(2500); } },
  {
    name: 'sql',
    path: '/sql',
    // A taller window keeps the sidebar's key card below the published area while the result rows fit in.
    viewport: { width: 1440, height: 1100 },
    clip: { x: 0, y: 0, width: 1440, height: 860 },
    async prepare(page) {
      const editor = page.locator('.cm-content, textarea').first();
      await editor.click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText(SQL);
      await page.locator('[data-tour="project-sql-run"]').first().click();
      await sleep(3500);
      // Drag the editor's resize grip up to its minimum height, as a person would, so the result rows show too.
      const box = await page.evaluate(() => {
        const el = document.querySelector('textarea[class*="resize"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.right - 3, y: r.bottom - 3 };
      });
      if (box) {
        await page.mouse.move(box.x, box.y);
        await page.mouse.down();
        await page.mouse.move(box.x, box.y - 300, { steps: 8 });
        await page.mouse.up();
      }
      await sleep(1000);
    },
  },
  {
    // The Providers tab: the Users tab lists e-mail addresses, which are never published. Scrolled past the realm card.
    name: 'auth',
    path: '/auth',
    async prepare(page) {
      // Anchors, not words: the dashboard may be in another language.
      await page.locator('[data-tour="project-auth-tab-providers"]').first().click();
      await sleep(2500);
      await scrollMain(page, 600);
    },
  },
  {
    // The bucket's file list, not the empty bucket list.
    name: 'storage',
    path: '/storage',
    async prepare(page) {
      await page.getByText('uploads', { exact: true }).first().click();
      await sleep(3000);
    },
  },
  { name: 'realtime', path: '/realtime', async prepare() { await sleep(2500); } },
  // Scrolled past the point-in-time card to the backup health and the export options.
  { name: 'backup', path: '/backup', async prepare(page) { await sleep(2500); await scrollMain(page, 340); } },
  { name: 'branches', path: '/branches', async prepare() { await sleep(2500); } },
  { name: 'advisors', path: '/advisors', async prepare() { await sleep(2500); } },
];

/**
 * Playwright's error for a dropped connection lists the request's headers, session token included, and the
 * job's log is public. The page sees a failed request instead, and the error is never printed.
 */
async function fetchQuietly(route) {
  try {
    return await route.fetch();
  } catch {
    await route.abort().catch(() => {});
    return null;
  }
}

/**
 * The dashboard brings the account's saved language and the cookie together after it loads. The page is told
 * the account's language is the one being captured, and no write to the profile leaves the browser.
 */
async function followLocale(context, locale) {
  await context.route(/\/auth\/profile(\?.*)?$/, async (route) => {
    const method = route.request().method();
    if (method === 'OPTIONS') return route.continue();
    if (method !== 'GET') return route.abort();
    const response = await fetchQuietly(route);
    if (!response) return;
    const body = await response.json().catch(() => null);
    return body && response.ok() ? route.fulfill({ response, json: { ...body, locale } }) : route.fulfill({ response });
  });
}

/**
 * The bell shows no unread number: what the demo account was told lately is not part of the product's
 * picture, and it changes from one language's run to the next. The list reaches the page empty; nothing is marked read.
 */
async function quietBell(context) {
  await context.route(/\/notifications(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() !== 'GET' || !['fetch', 'xhr'].includes(request.resourceType())) return route.continue();
    const response = await fetchQuietly(route);
    if (!response) return;
    return response.ok() ? route.fulfill({ response, json: { items: [], unreadCount: 0 } }) : route.fulfill({ response });
  });
}

/** What the dashboard draws while it is still loading: spinners, skeletons, a page marked busy. */
const LOADING = '.animate-spin, .animate-pulse, [aria-busy="true"], div[aria-hidden="true"].bg-muted.rounded-xs';

/** The page's own requests that have not ended. An event stream never ends and is not counted. */
function trackRequests(page) {
  const pending = new Set();
  page.on('request', (r) => { if (['fetch', 'xhr'].includes(r.resourceType())) pending.add(r); });
  page.on('requestfinished', (r) => pending.delete(r));
  page.on('requestfailed', (r) => pending.delete(r));
  page.on('response', (r) => { if ((r.headers()['content-type'] ?? '').includes('text/event-stream')) pending.delete(r.request()); });
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) pending.clear(); });
  return pending;
}

/**
 * Waits until the page has finished loading: nothing in flight and nothing on screen that says it is
 * loading, for two seconds in a row. A fixed pause would publish a spinner whenever the link is slow.
 */
async function settled(page, pending, timeout = 90_000) {
  const end = Date.now() + timeout;
  let quietSince = 0;
  while (Date.now() < end) {
    const busy = pending.size > 0 || (await page.evaluate((sel) => [...document.querySelectorAll(sel)].some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top < window.innerHeight && getComputedStyle(el).visibility !== 'hidden';
    }), LOADING));
    if (busy) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince >= 2000) return;
    await sleep(250);
  }
  throw new Error('the page was still loading');
}

/** The same clock everywhere a capture runs, so dates read alike on a laptop and in CI. */
const TIME_ZONE = 'UTC';

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: join(ROOT, 'apps', 'website', 'public', 'shots') },
      themes: { type: 'string', default: 'light,dark' },
      only: { type: 'string', default: '' },
      locales: { type: 'string', default: 'en' },
    },
  });
  let locales;
  try { locales = parseLocales(values.locales); } catch (e) { fail(e.message); }
  const env = process.env;
  if (!ACCOUNT.email || !ACCOUNT.password) fail('SHOTS_EMAIL and SHOTS_PASSWORD (or E2E_EMAIL and E2E_PASSWORD) must be set');
  const baseURL = (env.E2E_BASE_URL || 'https://app.basefyio.com').replace(/\/$/, '');
  const api = apiBase(baseURL, env);
  const projectId = await resolveProject(env, api);
  const known = { ids: [projectId], hosts: [new URL(api).host] };
  let version = 'unknown';
  try {
    version = (await (await fetch(`${api}/health`)).json())?.release?.version ?? version;
  } catch { /* keep unknown */ }

  let chromium;
  let sharp;
  try { ({ chromium } = fromE2e('@playwright/test')); } catch { fail('Playwright is missing: cd e2e && npm ci'); }
  try { sharp = fromSite('sharp'); } catch { fail('sharp is missing: cd apps/website && npm ci'); }
  const outDir = resolve(values.out);
  mkdirSync(outDir, { recursive: true });

  const quiet = () => {
    try {
      window.localStorage.setItem('basefyio_tours_auto', 'off');
      // The panels beside the page stay closed, whatever language their close buttons are in.
      window.localStorage.setItem('basefyio_ai_open', 'false');
      window.localStorage.setItem('basefyio_guide_panel_open', 'false');
      window.localStorage.setItem('basefyio_changelog_popup_dismissed', '2999-12-31');
      window.localStorage.setItem('basefyio_changelog_last_seen', '2999-12-31'); // no unread dot on the changelog button
    } catch { /* storage unavailable */ }
  };
  const browser = await chromium.launch();
  const signIn = await browser.newContext({ baseURL, viewport: VIEWPORT, locale: 'en-US' });
  await signIn.addInitScript(quiet);
  await followLocale(signIn, 'en'); // signing in must not save a language on the account either
  const lp = await signIn.newPage();
  await lp.goto('/login');
  await lp.locator('input[type="email"], input[name="email"]').first().fill(ACCOUNT.email);
  await lp.locator('input[type="password"]').first().fill(ACCOUNT.password);
  await lp.getByRole('button', { name: /^sign in$/i }).first().click();
  await lp.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const state = await signIn.storageState();
  await signIn.close();
  state.cookies = state.cookies.filter((c) => c.name !== 'bf_locale');

  const captured = [];
  const refused = [];
  for (const locale of locales) {
    for (const theme of values.themes.split(',').map((t) => t.trim())) {
      const ctx = await browser.newContext({ baseURL, viewport: VIEWPORT, deviceScaleFactor: SCALE, colorScheme: theme, locale: 'en-US', timezoneId: TIME_ZONE, storageState: state });
      await ctx.addCookies([{ name: 'bf_locale', value: locale, url: baseURL }]);
      await followLocale(ctx, locale);
      await quietBell(ctx);
      await ctx.addInitScript(quiet);
      await ctx.addInitScript((t) => { try { window.localStorage.setItem('theme', t); } catch { /* ignore */ } }, theme);
      const page = await ctx.newPage();
      page.setDefaultNavigationTimeout(90_000);
      const pending = trackRequests(page);
      for (const r of ROUTES) {
        if (values.only && !values.only.split(',').includes(r.name)) continue;
        const label = `${locale} ${r.name} ${theme}`;
        await page.setViewportSize(r.viewport ?? VIEWPORT);
        // A slow link fails a page, not the run: each page gets three goes.
        let failure = '';
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            await page.goto(`/dashboard/projects/${projectId}${r.path}`, { waitUntil: 'load' });
            await settled(page, pending);
            await closeSidePanels(page);
            if (r.prepare) await r.prepare(page);
            await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
            await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
            await settled(page, pending);
            failure = '';
            break;
          } catch (e) {
            failure = String(e?.message ?? e).split('\n')[0];
          }
        }
        if (failure) { refused.push(`${label}: ${failure}`); continue; }
        const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        if (isDark !== (theme === 'dark')) { refused.push(`${label}: the page did not switch theme`); continue; }
        const lang = await page.evaluate(() => document.documentElement.lang);
        if (!renderedIn(lang, locale)) { refused.push(`${label}: the page is in "${lang}", not in "${locale}"`); continue; }
        const clip = r.clip ?? CLIP;
        const scanKnown = r.allowApiHost ? { ids: known.ids, hosts: [] } : known;
        const scan = async () => findSensitive((await page.evaluate(textsInClip, clip)).filter((t) => !isHarmlessDemoText(t)), [], scanKnown);
        let kinds = await scan();
        if (kinds.length) {
          refused.push(`${label}: the clip shows ${kinds.join(', ')}`);
          if (process.env.SHOTS_DEBUG) console.error((await page.evaluate(textsInClip, clip)).filter((t) => t.length > 24).map((t) => `  long text: ${t.slice(0, 80)}`).join('\n'));
          continue;
        }
        const raw = await page.screenshot({ type: 'png', clip, animations: 'disabled' });
        kinds = await scan();
        if (kinds.length) { refused.push(`${label}: the page changed during capture and shows ${kinds.join(', ')}`); continue; }
        const file = shotFile(locale, r.name, theme);
        mkdirSync(dirname(join(outDir, file)), { recursive: true });
        const img = sharp(raw).resize({ width: OUT_WIDTH }).webp({ quality: 80, effort: 6 });
        const info = await img.toFile(join(outDir, file));
        captured.push({ locale, shot: { name: r.name, theme, file, width: info.width, height: info.height, bytes: info.size, capturedAt: new Date().toISOString(), platformVersion: version } });
        console.log(`captured ${file} ${info.width}x${info.height} ${Math.round(info.size / 1024)} KB`);
        await sleep(1200);
      }
      await ctx.close();
    }
  }
  await browser.close();
  if (!values.only) writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(buildManifest({ generatedBy: 'scripts/evidence/shots.mjs', source: DEMO ? 'demo' : 'fixture', baseHost: new URL(baseURL).host }, captured), null, 2) + '\n');
  for (const m of refused) console.error(`REFUSED  ${m}`);
  if (refused.length) process.exit(1);
}

// Whatever slips past a handler ends the run with its first line only: the rest may carry request headers.
for (const event of ['unhandledRejection', 'uncaughtException']) {
  process.on(event, (e) => { console.error(`error: ${String(e?.message ?? e).split('\n')[0]}`); process.exit(2); });
}

main().catch((e) => { console.error(`error: ${e?.message ? String(e.message).split('\n')[0] : 'unexpected failure'}`); process.exit(2); });
