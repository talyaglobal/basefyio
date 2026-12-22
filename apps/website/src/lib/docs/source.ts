import "server-only";
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { ENTERPRISE, LAUNCH, PLAN_TABLE_ROWS } from "@/lib/content/plan-facts";
import { docsUrl } from "@/lib/public-hosts";
import { docsPageBySlug, DOCS_PAGES, type DocsPage } from "./tree";
import { fillDocsVars } from "./vars";

/** content/docs, next to src/. The standalone build carries it (next.config.mjs outputFileTracingIncludes). */
const CONTENT_DIR = path.join(process.cwd(), "content/docs");

/** The body of a page (frontmatter removed) with its {{NAME}} values filled in. */
export function docsBody(slug: string): string {
  const raw = fs.readFileSync(path.join(CONTENT_DIR, `${slug}.mdx`), "utf8");
  return fillDocsVars(matter(raw).content);
}

// ── The plan table on Pricing & limits ─────────────────────────────────────

/**
 * Rows of the plan table: label, Free, Pro, Enterprise (src/lib/content/plan-facts.json).
 * Prices are the launch prices with the regular price beside them; static docs never name the end date.
 */
export const PLAN_LIMIT_ROWS: Array<[string, string, string, string]> = [
  ...PLAN_TABLE_ROWS.map(([label, free, pro]): [string, string, string, string] =>
    label === "Price per month"
      ? [label, free, `${pro} (launch price; regular ${LAUNCH.proRegular})`, `From $${ENTERPRISE.fromUsd} (launch price; regular from $${ENTERPRISE.regularFromUsd}), quoted`]
      : [label, free, pro, "Set in your contract"],
  ),
  ["Daily database backups", "Included", "Included", "Included"],
  ["Support", "—", "—", "Priority"],
  ["Compute", "Shared", "Shared", "Shared"],
  ["Embeddings on the platform's key", "—", "1,000,000 tokens / project / day", "1,000,000 tokens / project / day"],
];

export const PLAN_LIMIT_HEADER = ["", "Free", "Pro", "Enterprise"];

// ── Markdown twin ──────────────────────────────────────────────────────────

const STATUS_WORD: Record<string, string> = { preview: "Preview", "opt-in": "Opt-in", "plan-bound": "Plan-bound" };

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1]?.replace(/&quot;/g, '"');
}

/** Turns the few MDX components back into plain Markdown, outside code blocks only. */
function mdxToMarkdown(body: string): string {
  const parts = body.split(/^(`{3,}[^\n]*\n[\s\S]*?^`{3,}[ \t]*$)/m);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) {
        // A fenced block: keep it, but drop our meta (title, line marks) the reader does not need.
        return part.replace(/^(`{3,})(\w*)[^\n]*/, "$1$2");
      }
      return part
        .replace(/<PlanLimitsTable\s*\/>/g, () =>
          [PLAN_LIMIT_HEADER, PLAN_LIMIT_HEADER.map(() => "---"), ...PLAN_LIMIT_ROWS].map((r) => `| ${r.join(" | ")} |`).join("\n"),
        )
        .replace(/<Callout([^>]*)>\s*\n([\s\S]*?)\n\s*<\/Callout>/g, (_m, attrs: string, inner: string) => {
          const tone = attr(attrs, "tone") ?? "note";
          const label = attr(attrs, "label") ?? tone.charAt(0).toUpperCase() + tone.slice(1);
          return [`> **${label}**`, ">", ...inner.trim().split("\n").map((l) => (l ? `> ${l}` : ">"))].join("\n");
        })
        .replace(/<Status([^>]*)\/>/g, (_m, attrs: string) => {
          const kind = attr(attrs, "kind") ?? "";
          const plans = attr(attrs, "plans");
          return `(${STATUS_WORD[kind] ?? kind}${plans ? `: ${plans}` : ""})`;
        })
        .replace(/^[ \t]*<\/?(Steps|CodeTabs)>[ \t]*\n?/gm, "")
        .replace(/\s*\\\{#[a-z0-9-]+\\\}[ \t]*$/gm, "");
    })
    .join("")
    .replace(/\n{3,}/g, "\n\n");
}

/** The page as plain Markdown: title, description, the source address, then the body. */
export function docsMarkdown(page: DocsPage): string {
  const body = mdxToMarkdown(docsBody(page.slug)).trim();
  return `# ${page.heading}\n\n> ${page.description}\n\nSource: ${docsUrl(page.href)}\n\n${body}\n`;
}

export function docsMarkdownBySlug(slug: string): string | null {
  const page = docsPageBySlug(slug);
  return page ? docsMarkdown(page) : null;
}

// ── Search records ─────────────────────────────────────────────────────────

export interface DocsSearchRecord {
  /** App-router path of the page; add "#anchor" for a section. */
  href: string;
  anchor?: string;
  page: string;
  group: string;
  /** Section heading, or the page heading for the text before the first section. */
  title: string;
  text: string;
  keywords?: string;
}

/** Markdown reduced to words: no fences, link targets, emphasis marks or table rules. */
function plain(md: string): string {
  return md
    .replace(/^`{3,}.*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>|]/g, " ")
    .replace(/\\([\\{}[\]*_`#])/g, "$1")
    .replace(/^\s*-{3,}\s*$/gm, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** One record per page section (h2 and h3), with the slugs the rendered page gives them. */
export async function docsSearchRecords(): Promise<DocsSearchRecord[]> {
  const { slugifyHeading } = await import("./plugins");
  const records: DocsSearchRecord[] = [];
  for (const page of DOCS_PAGES) {
    const raw = mdxToMarkdown(docsBody(page.slug));
    const seen = new Map<string, number>();
    let current: DocsSearchRecord = { href: page.href, page: page.heading, group: page.group, title: page.heading, text: "", keywords: page.keywords.join(" ") };
    const flush = () => {
      current.text = plain(current.text).slice(0, 1200);
      if (current.text || !current.anchor) records.push(current);
    };
    let inFence = false;
    const lines = docsBody(page.slug).split("\n");
    // Walk the original body for explicit ids, the twin for the text.
    const explicitIds = new Map<number, string>();
    let hIndex = 0;
    for (const line of lines) {
      if (/^`{3,}/.test(line)) inFence = !inFence;
      if (inFence) continue;
      const h = /^(#{2,3})\s+(.*)$/.exec(line);
      if (h) {
        const m = /\\\{#([a-z0-9-]+)\\\}\s*$/.exec(h[2]);
        if (m) explicitIds.set(hIndex, m[1]);
        hIndex++;
      }
    }
    inFence = false;
    hIndex = 0;
    for (const line of raw.split("\n")) {
      if (/^`{3,}/.test(line)) inFence = !inFence;
      const h = inFence ? null : /^(#{2,3})\s+(.*)$/.exec(line);
      if (h) {
        flush();
        const title = plain(h[2].replace(/\(Preview\)|\(Opt-in\)|\(Plan-bound[^)]*\)/g, ""));
        let id = explicitIds.get(hIndex) ?? (slugifyHeading(title) || "section");
        const count = seen.get(id) ?? 0;
        seen.set(id, count + 1);
        if (count > 0 && !explicitIds.has(hIndex)) id = `${id}-${count}`;
        hIndex++;
        current = { href: page.href, anchor: id, page: page.heading, group: page.group, title, text: "" };
        continue;
      }
      current.text += `${line}\n`;
    }
    flush();
  }
  return records;
}

// ── llms-full.txt ──────────────────────────────────────────────────────────

/** Every docs page as Markdown, headings one level down so they sit under one "## Documentation". */
export function docsLlmsFull(): string {
  const pages = DOCS_PAGES.map((page) => {
    let inFence = false;
    return docsMarkdown(page)
      .split("\n")
      .map((line) => {
        if (/^`{3,}/.test(line)) inFence = !inFence;
        return !inFence && /^#{1,5} /.test(line) ? `#${line}` : line;
      })
      .join("\n")
      .trim();
  });
  return `## Documentation\n\n${pages.join("\n\n")}\n`;
}
