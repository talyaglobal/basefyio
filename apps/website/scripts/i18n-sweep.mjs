#!/usr/bin/env node
/**
 * Looks at every page of the site in the pseudo-locale (en-XA: accented letters) and lists what is still in
 * plain English: text that never went into a catalog. It sees what scripts/i18n-lint.mjs cannot, such as
 * text in constants, returned strings and data. It also checks what is marked as English (lang="en") and,
 * on a page whose body has no translation, that the head and the JSON-LD are English.
 *
 *   node scripts/i18n-sweep.mjs [--only <path part>] [--json]
 *
 * Run by hand from apps/website, with nothing else using its .next folder: it starts `next dev`, because
 * a production server never offers en-XA. It needs Playwright and Chromium from e2e/ (npm ci there; or
 * SWEEP_PLAYWRIGHT=<folder with node_modules/playwright>). Upstream data comes from
 * i18n-sweep.fixtures.cjs; nothing leaves the machine. Exit code 1 when anything is found.
 * See docs/ops/i18n-guards.md, "Looking at the pages".
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NEUTRAL_WORDS } from "../../../scripts/i18n-lint.config.mjs";
import { ACCENTED } from "../../../scripts/i18n/pseudo.mjs";
import { isUnlocalizedPath } from "../src/lib/i18n/href.ts";
import { isTranslatedPath } from "../src/lib/i18n/translations.ts";
import { NAMES, TEXTS } from "./i18n-sweep.allow.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(APP, "../..");
const PSEUDO_CATALOGS = path.join(APP, "messages/en-XA");
const APEX = "basefyio.localhost";
const HOSTS = [APEX, `docs.${APEX}`, `status.${APEX}`];

/** Pages the sitemap does not list, or not with the fixture's data. */
const EXTRA = {
  [APEX]: ["/no-such-page", "/cli-connect", "/cli-connect?token=abc&port=5555", "/changelog/i18n-sweep-feature", "/careers/i18n-sweep-role", "/careers/i18n-sweep-role/apply", "/careers/open-application", "/careers/open-application/apply"],
  [`status.${APEX}`]: ["/?subscribed=1", "/?subscribed=0", "/?unsubscribed=1", "/?unsubscribed=0"],
};
/** Pages where the menus and dialogs are opened too; the frame is the same on the others. */
const OPEN = new Set([`${APEX}/`, `${APEX}/enterprise`, `docs.${APEX}/auth`, `status.${APEX}/`, `${APEX}/careers/open-application/apply`]);

// ---------- what is plain English ----------

const glossary = JSON.parse(fs.readFileSync(path.join(REPO, "packages/i18n/glossary.json"), "utf8"));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAME = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...glossary.neverTranslate.error, ...NEUTRAL_WORDS, ...NAMES].sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
/** Names of several words go first: a command holds options, which the next rule takes out. */
const PHRASE = new RegExp(NAMES.filter((n) => n.includes(" ")).sort((a, b) => b.length - a.length).map(escapeRe).join("|"), "g");
/**
 * Upstream data, addresses, paths, file names, identifiers, options, versions: never words of a sentence.
 * Dates and times too: Intl has no pseudo-locale and writes en-XA dates in English (src/lib/i18n/dates.test.ts looks for dates fixed to English).
 */
const NOT_WORDS = [/\b(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}\b(?:, \d{1,2}:\d{2}\s[AP]M\b)?|\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]* \d{4}\b/g, /\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/g, /⟦[^⟧]*⟧/g, /https?:\/\/\S+/g, /\S+@\S+/g, /(?<!\S)[/~$#.-]\S+/g, /\S*[\p{L}\d][/_=:][\p{L}\d]\S*/gu, /[\p{L}\d-]+(?:\.[\p{L}\d-]+)+(?:\/\S*)?/gu];
const PLAIN_WORD = /(?<![\p{L}\p{M}\p{N}_])[A-Za-z]{2,}(?![\p{L}\p{M}\p{N}_])/gu;
const PSEUDO_WORD = new RegExp(`(?<![\\p{L}\\p{N}])[${ACCENTED}]{2,}(?![\\p{L}\\p{N}])`, "u");

const allowed = (text, element) => TEXTS.some((t) => (typeof t.text === "string" ? t.text === text : t.text.test(text)) && (!t.selector || element?.in?.includes(t.selector)));
/** The plain English words of a text that no rule accounts for. */
export function plainWords(text) {
  let rest = text.replace(PHRASE, " ");
  for (const re of NOT_WORDS) rest = rest.replace(re, " ");
  return rest.replace(NAME, " ").match(PLAIN_WORD) ?? [];
}
export const hasPseudo = (text) => PSEUDO_WORD.test(text);

// ---------- in the page ----------

/** Every text and every spoken or shown attribute, hidden ones included: a closed answer is opened sometime. */
function collect(selectors) {
  const CODE = "code, pre, kbd, samp, .font-bf-mono, [data-sample]";
  const out = [];
  const describe = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      const role = e.getAttribute("role");
      parts.unshift(e.tagName.toLowerCase() + (e.id && !/^_|[«:]/.test(e.id) ? `#${e.id}` : "") + (role ? `[role=${role}]` : ""));
    }
    return parts.join(" > ");
  };
  const add = (el, kind, text) => {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t || el.closest("script, style, noscript, template, nextjs-portal")) return;
    out.push({ kind, text: t, lang: el.closest("[lang]")?.getAttribute("lang") ?? "", code: kind === "text" && Boolean(el.closest(CODE)), at: describe(el), in: selectors.filter((s) => el.closest(s)) });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.parentElement) add(walker.currentNode.parentElement, "text", walker.currentNode.data);
  for (const name of ["aria-label", "title", "alt", "placeholder"]) for (const el of document.body.querySelectorAll(`[${name}]`)) add(el, name, el.getAttribute(name));
  return out;
}

function readHead() {
  const meta = [...document.querySelectorAll("title:not(svg title), meta[name=description], meta[property^='og:'], meta[name^='twitter:']")]
    .map((el) => ({ name: el.getAttribute("name") ?? el.getAttribute("property") ?? "title", text: el.getAttribute("content") ?? el.textContent ?? "" }))
    .filter((m) => /title|description$/.test(m.name));
  // The label of a heading's anchor repeats the heading, code words included.
  const headings = [...document.querySelectorAll("[lang=en] :is(h1, h2, h3, h4), :is(h1, h2, h3, h4)[lang=en]")].map((h) => {
    const copy = h.cloneNode(true);
    copy.querySelectorAll("a[aria-label]").forEach((a) => a.remove());
    return copy.textContent ?? "";
  }).map((s) => s.replace(/\s+/g, " ").trim());
  return { headings, meta, jsonLd: [...document.querySelectorAll("script[type='application/ld+json']")].map((s) => s.textContent ?? ""), notices: document.querySelectorAll("[data-english-only]").length };
}

// ---------- judging ----------

/** The names and descriptions of a page's own JSON-LD nodes; the items of a list are records. */
function schemaTexts(json) {
  const out = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    for (const key of ["name", "headline", "description"]) if (typeof node[key] === "string") out.push(node[key]);
    if (node["@type"] === "BreadcrumbList") node.itemListElement.forEach((i) => out.push(i.name));
    if (node["@graph"]) visit(node["@graph"]);
  };
  visit(json);
  return out;
}

export function judge(texts, records = new Set()) {
  const found = [];
  for (const t of texts) {
    if (t.lang === "en") {
      if (hasPseudo(t.text)) found.push({ ...t, problem: "translated text marked as English" });
      continue;
    }
    // Text marked as a third language, such as a Turkish notice, says so itself.
    if (t.code || (t.lang && t.lang !== "en-XA") || allowed(t.text, t)) continue;
    const words = plainWords(t.text);
    if (!words.length) continue;
    // A value inside a translated sentence: fine when it is the title of a page that is English elsewhere.
    if (hasPseudo(t.text)) {
      const rest = [...records].filter((r) => t.text.includes(r)).sort((a, b) => b.length - a.length).reduce((s, r) => s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(r)}(?![\\p{L}\\p{N}])`, "gu"), " "), t.text);
      if (!plainWords(rest).length) continue;
      found.push({ ...t, problem: "English value in a translated sentence", words: plainWords(rest) });
    } else found.push({ ...t, problem: "plain English" });
  }
  return found;
}

/**
 * The page with an English head that carries no notice: the apply form is translated, only the posting's title and meta line
 * come from the API.
 */
const NO_NOTICE = /^\/careers\/[^/]+\/apply$/;

export function judgeHead(appPath, head) {
  const found = [];
  const push = (at, text, problem) => found.push({ kind: "head", at, text, problem });
  // In the pseudo-locale only the long pages from the catalogs have a translation.
  const english = !isTranslatedPath(appPath, "en-XA");
  const schema = head.jsonLd.flatMap((s) => (english ? [s] : schemaTexts(JSON.parse(s))));
  for (const [at, text] of [...head.meta.map((m) => [m.name, m.text]), ...schema.map((s) => ["JSON-LD", s])]) {
    if (english ? hasPseudo(text) : !hasPseudo(text) && !allowed(text) && plainWords(text).length) push(at, text.slice(0, 160), english ? "translated head on a page with an English body" : "plain English in the head");
  }
  const bare = NO_NOTICE.test(appPath);
  if (english && !bare && head.notices !== 1) push("body", `${head.notices} notices`, "no English-only notice");
  if (english && bare && head.notices) push("body", `${head.notices} notices`, "English-only notice on a page that needs none");
  if (!english && head.notices) push("body", `${head.notices} notices`, "English-only notice on a translated page");
  return found;
}

// ---------- the server ----------

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const request = (port, host, target) =>
  new Promise((resolve, reject) => {
    http.get({ host: "localhost", port, path: target, headers: { host: `${host}:${port}` } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });

function startServer(port) {
  const locales = Object.fromEntries(["SITE", "APP", "CONSOLE", "EMAIL"].map((s) => [`I18N_${s}_LOCALES`, "en,en-XA"]));
  const child = spawn(process.execPath, [path.join(APP, "node_modules/next/dist/bin/next"), "dev", "--port", String(port)], {
    cwd: APP,
    // Its own process group, so that stopping it stops the workers it starts and nothing else.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: "UTC", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_SITE_URL: `https://${APEX}`, NEXT_PUBLIC_RELEASE_STAGE: "beta", ...locales, NODE_OPTIONS: `--require ${JSON.stringify(path.join(APP, "scripts/i18n-sweep.fixtures.cjs"))}` },
  });
  let log = "";
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the server did not start:\n${log}`)), 60_000);
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { log += d; if (/Ready in/.test(log)) { clearTimeout(timer); resolve(); } });
    exited.then(() => reject(new Error(`the server stopped:\n${log}`)));
  });
  ready.catch(() => {});
  let stopped = false;
  return { ready, log: () => log, stop: () => { if (!stopped) { stopped = true; try { process.kill(-child.pid, "SIGTERM"); } catch { /* it is gone */ } } return exited; } };
}

// ---------- the run ----------

/** Opens what hides text: menus, dialogs, the docs search, the messages of an empty form. */
async function openEverything(page, visit, read) {
  const texts = [];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const triggers = "button[aria-expanded=false], button[aria-haspopup], form button[type=submit]";
    const count = await page.locator(triggers).count();
    for (let i = 0; i < count; i++) {
      await visit();
      const trigger = page.locator(triggers).nth(i);
      if (!(await trigger.isVisible().catch(() => false))) continue;
      await trigger.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(250);
      texts.push(...(await read()));
      const search = page.locator("[role=dialog] input[role=combobox]");
      if (await search.isVisible().catch(() => false)) for (const query of ["auth", "zzzzzz"]) {
        await search.fill(query);
        await page.waitForTimeout(400);
        texts.push(...(await read()));
      }
    }
  }
  return texts;
}

async function main(argv) {
  const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
  const json = argv.includes("--json");
  const { chromium } = createRequire(path.join(process.env.SWEEP_PLAYWRIGHT ?? path.join(REPO, "e2e"), "package.json"))("playwright");

  let server;
  let browser;
  const clean = async () => {
    await browser?.close().catch(() => {});
    await server?.stop();
    fs.rmSync(PSEUDO_CATALOGS, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void clean().then(() => process.exit(130)));
  try {
    const pseudo = spawnSync(process.execPath, [path.join(REPO, "scripts/i18n/pseudo.mjs"), "--app", "website"], { encoding: "utf8" });
    if (pseudo.status !== 0) throw new Error(pseudo.stderr);
    const port = await freePort();
    server = startServer(port);
    await server.ready;
    browser = await chromium.launch();
    const context = await browser.newContext({ locale: "en-US", reducedMotion: "reduce" });
    await context.addCookies(HOSTS.map((domain) => ({ name: "bf_locale", value: "en-XA", domain, path: "/" })));
    // Only this server: no analytics, no captcha, no API.
    await context.route((url) => url.port !== String(port), (route) => route.abort());

    const pages = [];
    for (const host of HOSTS) {
      const { body } = await request(port, host, "/sitemap.xml");
      const listed = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
      if (!listed.length) throw new Error(`no sitemap on ${host}`);
      for (const target of new Set([...listed, ...(EXTRA[host] ?? [])])) if (!isUnlocalizedPath(target.split("?")[0]) && (!only || `${host}${target}`.includes(only))) pages.push({ host, target });
    }

    const page = await context.newPage();
    const seen = [];
    for (const { host, target } of pages) {
      const url = `http://${host}:${port}${target}`;
      const visit = async () => {
        const res = await page.goto(url, { waitUntil: "load", timeout: 90_000 });
        await page.waitForTimeout(100);
        return res;
      };
      const read = () => page.evaluate(collect, TEXTS.flatMap((t) => (t.selector ? [t.selector] : [])));
      const res = await visit();
      if (res.status() >= 500 || (await page.evaluate(() => document.documentElement.lang)) !== "en-XA") throw new Error(`${url}: status ${res.status()}, not in en-XA`);
      const texts = await read();
      const head = await page.evaluate(readHead);
      if (OPEN.has(`${host}${target}`)) texts.push(...(await openEverything(page, visit, read)));
      const name = target.split("?")[0].replace(/\/$/, "");
      const appPath = host.startsWith("docs.") ? `/docs${name}` : host.startsWith("status.") ? "/status" : name || "/";
      seen.push({ url: `${host}${target}`, appPath, texts, head });
      if (!json) process.stderr.write(".");
    }
    if (!json) process.stderr.write("\n");

    // Titles of pages, sidebar groups and the like: they are shown marked as English somewhere.
    const records = new Set(seen.flatMap((p) => [...p.head.headings, ...p.texts.filter((t) => t.lang === "en" && !t.code && t.text.length < 120).map((t) => t.text)]).filter((r) => r.length > 2));
    const findings = new Map();
    for (const p of seen) for (const f of [...judge(p.texts, records), ...judgeHead(p.appPath, p.head)]) {
      const key = [f.problem, f.kind, f.at, f.text].join("\n");
      if (!findings.has(key)) findings.set(key, { url: p.url, problem: f.problem, kind: f.kind, at: f.at, text: f.text, ...(f.words ? { words: f.words } : {}), pages: new Set() });
      findings.get(key).pages.add(p.url);
    }
    const list = [...findings.values()].map((f) => ({ ...f, pages: f.pages.size }));
    if (json) console.log(JSON.stringify({ pages: seen.length, findings: list }, null, 2));
    else {
      for (const url of new Set(list.map((f) => f.url))) {
        console.log(`\n${url}`);
        for (const f of list.filter((x) => x.url === url)) console.log(`  ${f.at}  ${f.kind}  ${f.problem}: ${JSON.stringify(f.text.slice(0, 160))}${f.words ? ` (${f.words.slice(0, 8).join(", ")})` : ""}${f.pages > 1 ? `  +${f.pages - 1} pages` : ""}`);
      }
      console.log(`\ni18n-sweep: ${seen.length} pages, ${list.length ? `${list.length} findings` : "nothing left in English"}`);
    }
    return list.length ? 1 : 0;
  } finally {
    await clean();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
