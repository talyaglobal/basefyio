#!/usr/bin/env node
/**
 * Builds src/lib/docs/manifest.json from the docs content (content/docs/*.mdx and meta.json),
 * and checks that the content is sound.
 *
 * The manifest is what every part of the docs that cannot read files reads: the middleware
 * (edge runtime), the sidebar, the dashboard's Docs menu (/api/docs-nav), the sitemap and
 * scripts/check-seo-links.mjs. It also holds each page's "Updated" date: the Docker build has no
 * .git, so the date is taken from git here and committed with the content.
 *
 *   node scripts/docs-manifest.mjs           write the manifest (run after changing a page)
 *   node scripts/docs-manifest.mjs --check   fail when the manifest is stale or a page is broken
 *
 * The check compiles every page and every translation as MDX, so a stray "{" or "<" fails here instead of on the
 * first request.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT = path.join(root, "content/docs");
const OUT = path.join(root, "src/lib/docs/manifest.json");
const check = process.argv.includes("--check");

/** Placeholders a page may use; they are replaced at render time (src/lib/docs/vars.ts). */
const PLACEHOLDERS = ["API_URL", "APP_URL", "SIGNUP_URL", "APP_HOST", "STATUS_URL", "PRO_REGULAR_PER_MONTH", "ENTERPRISE_FROM", "ENTERPRISE_REGULAR_FROM", "FREE_MAX_MEMBERS", "PRO_MAX_MEMBERS", "ENTERPRISE_MAX_MEMBERS"];
/** Components a page may use; they are mapped in src/components/docs/mdx-components.tsx. */
const COMPONENTS = ["Callout", "Steps", "CodeTabs", "Status", "PlanLimitsTable", "FunctionTemplate", "kbd", "br"];
const APPLIES = ["Hosted", "Self-hosted", "Hosted and self-hosted"];
const ICONS = ["book", "database", "link", "radio", "key", "harddrive", "server", "code", "terminal", "shield", "cloud", "bot"];

/**
 * One spelling per placeholder value. A reader pastes the real value over it, so the same thing
 * is written the same way on every page: <project-id>, <anon-key>, <service-key>. The hosted API
 * address is never typed: {{API_URL}} is the installation's own (a self-hosted install differs).
 */
const SPELLINGS = [
  { bad: /<your-anon-key>|\byour-anon-key\b|\bYOUR_ANON_KEY\b|<anon key>|<anon_key>|<ANON_KEY>/, use: "<anon-key>" },
  { bad: /<your-service-key>|\byour-service-key\b|\bYOUR_SERVICE_KEY\b|<service key>|<service_key>|<SERVICE_KEY>/, use: "<service-key>" },
  { bad: /<your-project-id>|\byour-project-id\b|\bYOUR_PROJECT_ID\b|<project id>|<project_id>|<projectId>|<PROJECT_ID>/, use: "<project-id>" },
  { bad: /api\.basefyio\.com/, use: "{{API_URL}}" },
];

const errors = [];
const fail = (msg) => errors.push(msg);

const meta = JSON.parse(fs.readFileSync(path.join(CONTENT, "meta.json"), "utf8"));
const files = fs
  .readdirSync(CONTENT)
  .filter((f) => f.endsWith(".mdx"))
  .map((f) => f.replace(/\.mdx$/, ""))
  .sort();

const listed = meta.tabs.flatMap((t) => t.groups.flatMap((g) => g.pages));
for (const slug of files) if (!listed.includes(slug)) fail(`${slug}.mdx is not listed in meta.json`);
for (const slug of listed) if (!files.includes(slug)) fail(`meta.json lists "${slug}" but content/docs/${slug}.mdx does not exist`);
for (const slug of new Set(listed)) if (listed.filter((s) => s === slug).length > 1) fail(`meta.json lists "${slug}" twice`);
for (const tab of meta.tabs) for (const g of tab.groups) if (!g.pages.length) fail(`group "${g.title}" is empty`);

function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/**
 * The day the page last changed: the last commit that touched it, or today while it has
 * uncommitted changes. A page moved from the old TSX docs keeps that page's last date.
 */
function updatedDate(slug) {
  const rel = `content/docs/${slug}.mdx`;
  const today = new Date().toISOString().slice(0, 10);
  if (git(["status", "--porcelain", "--", rel])) return today;
  const history = git(["log", "--format=%cs", "--", rel]).split("\n").filter(Boolean);
  const legacy = git(["log", "-1", "--format=%cs", "--", slug === "index" ? "src/app/docs/page.tsx" : `src/app/docs/${slug}/page.tsx`]);
  // Only the commit that moved it from TSX: the content last changed on the old page.
  if (history.length <= 1 && legacy) return legacy;
  return history[0] || legacy || today;
}

const previous = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : null;

const pages = {};
for (const slug of listed) {
  if (!files.includes(slug)) continue;
  const raw = fs.readFileSync(path.join(CONTENT, `${slug}.mdx`), "utf8");
  const { data, content } = matter(raw);
  for (const key of ["title", "heading", "description", "nav", "icon"]) {
    if (typeof data[key] !== "string" || !data[key].trim()) fail(`${slug}.mdx: frontmatter "${key}" is missing`);
  }
  if (data.icon && !ICONS.includes(data.icon)) fail(`${slug}.mdx: unknown icon "${data.icon}"`);
  if (data.appliesTo && !APPLIES.includes(data.appliesTo)) fail(`${slug}.mdx: appliesTo must be one of ${APPLIES.join(", ")}`);
  if (data.keywords && !Array.isArray(data.keywords)) fail(`${slug}.mdx: keywords must be a list`);
  for (const m of content.matchAll(/\{\{(\w+)\}\}/g)) if (!PLACEHOLDERS.includes(m[1])) fail(`${slug}.mdx: unknown placeholder {{${m[1]}}}`);
  for (const { bad, use } of SPELLINGS) {
    for (const line of content.split("\n")) {
      const m = bad.exec(line);
      if (m) fail(`${slug}.mdx: write ${use}, not "${m[0]}" (${line.trim().slice(0, 60)})`);
    }
  }
  const withoutCode = content.replace(/^[ \t]*(`{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "").replace(/`[^`\n]*`/g, "");
  for (const m of withoutCode.matchAll(/<\/?([A-Za-z][\w.]*)/g)) if (!COMPONENTS.includes(m[1])) fail(`${slug}.mdx: unknown element <${m[1]}>`);

  pages[slug] = {
    title: data.title,
    heading: data.heading,
    description: data.description,
    nav: data.nav,
    icon: data.icon,
    keywords: data.keywords ?? [],
    appliesTo: data.appliesTo ?? "Hosted and self-hosted",
    ...(data.since ? { since: String(data.since) } : {}),
    updated: check ? (previous?.pages?.[slug]?.updated ?? "") : updatedDate(slug),
  };
}

// Every page must compile as MDX, with the placeholders filled in as they are at render time.
if (check) {
  const { compile } = await import("@mdx-js/mdx");
  const remarkGfm = (await import("remark-gfm")).default;
  const sources = Object.keys(pages).map((slug) => [`${slug}.mdx`, path.join(CONTENT, `${slug}.mdx`)]);
  // The translations too. That they match the English page is checked by scripts/i18n-verify.mjs.
  const translations = path.join(root, "content/i18n");
  for (const file of fs.existsSync(translations) ? fs.readdirSync(translations, { recursive: true }).map(String).sort() : []) {
    if (file.endsWith(".mdx")) sources.push([`content/i18n/${file}`, path.join(translations, file)]);
  }
  for (const [name, file] of sources) {
    const { content } = matter(fs.readFileSync(file, "utf8"));
    const source = content.replace(/\{\{(\w+)\}\}/g, "https://example.com");
    try {
      await compile(source, { remarkPlugins: [remarkGfm] });
    } catch (e) {
      fail(`${name} does not compile: ${String(e.message ?? e).split("\n")[0]}`);
    }
  }
}

const manifest = {
  $comment: "Generated by scripts/docs-manifest.mjs from content/docs. Do not edit by hand.",
  tabs: meta.tabs.map((t) => ({ id: t.id, label: t.label, groups: t.groups.map((g) => ({ title: g.title, pages: g.pages })) })),
  pages,
};

if (check) {
  if (!previous) fail("src/lib/docs/manifest.json is missing: run npm run docs:manifest");
  else {
    const strip = (m) => JSON.stringify({ ...m, pages: Object.fromEntries(Object.entries(m.pages).map(([k, v]) => [k, { ...v, updated: undefined }])) });
    if (strip(previous) !== strip(manifest)) fail("src/lib/docs/manifest.json is out of date: run npm run docs:manifest");
    for (const [slug, p] of Object.entries(previous.pages ?? {})) if (!/^\d{4}-\d{2}-\d{2}$/.test(p.updated ?? "")) fail(`manifest: ${slug} has no updated date`);
  }
} else if (!errors.length) {
  fs.writeFileSync(OUT, JSON.stringify(manifest, null, 2) + "\n");
}

if (errors.length) {
  console.error(`✗ docs: ${errors.length} problem${errors.length === 1 ? "" : "s"}\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}
console.log(check ? `✓ docs: ${Object.keys(pages).length} pages compile, manifest up to date.` : `✓ docs manifest written (${Object.keys(pages).length} pages).`);
