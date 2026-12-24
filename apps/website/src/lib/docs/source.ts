import "server-only";
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { DEFAULT_LOCALE } from "@basefyio/i18n";
import { englishTranslator } from "@/i18n/english-translator";
import { translatorFor } from "@/i18n/locale-messages";
import type { Translator } from "@/i18n/translator";
import { translatedPage } from "@/lib/i18n/translated-text";
import { hasTranslation } from "@/lib/i18n/translations";
import { chunkText, type SearchRecord } from "@/lib/docs-search-engine";
import { docsUrl } from "@/lib/public-hosts";
import { planLimitHeader, planLimitRows } from "./plans";
import { docsPageBySlug, DOCS_PAGES, treeKey, type DocsPage } from "./tree";
import { slugifyHeading } from "./plugins";
import { docsVars, fillDocsVars } from "./vars";

/** content/docs, next to src/. The standalone build carries it (next.config.mjs outputFileTracingIncludes). */
const CONTENT_DIR = path.join(process.cwd(), "content/docs");

/** What the text of a page needs in its language: the values it names and the words of the plan table. */
export interface DocsLanguage {
  locale: string;
  plans: Translator<"docs.plans">;
}

const ENGLISH_DOCS: DocsLanguage = { locale: DEFAULT_LOCALE, plans: englishTranslator("docs.plans") };

/** The language a page's own text is in for a reader of `locale`: `locale` where the page is translated, English otherwise. */
export async function docsLanguage(slug: string, locale: string): Promise<DocsLanguage> {
  return locale !== DEFAULT_LOCALE && hasTranslation("docs", slug, locale) ? { locale, plans: await translatorFor(locale, "docs.plans") } : ENGLISH_DOCS;
}

/** The body of a page (frontmatter removed) with its {{NAME}} values filled in. */
export function docsBody(slug: string, { locale, plans }: DocsLanguage = ENGLISH_DOCS): string {
  const body = translatedPage("docs", slug, locale)?.content ?? matter(fs.readFileSync(path.join(CONTENT_DIR, `${slug}.mdx`), "utf8"), {}).content;
  return fillDocsVars(body, docsVars(plans, locale));
}

/** A page as `locale` shows it: its title, h1, description, name in the menu and keywords, translated or English. */
export function docsPageIn(page: DocsPage, locale: string): DocsPage {
  const data = translatedPage("docs", page.slug, locale)?.data;
  if (!data) return page;
  const text = (key: "title" | "heading" | "description" | "nav") => (typeof data[key] === "string" && data[key] ? (data[key] as string) : page[key]);
  return {
    ...page,
    title: text("title"),
    heading: text("heading"),
    description: text("description"),
    nav: text("nav"),
    keywords: Array.isArray(data.keywords) ? data.keywords.map(String) : page.keywords,
  };
}

// ── Markdown twin ──────────────────────────────────────────────────────────

const STATUS_WORD: Record<string, string> = { preview: "Preview", "opt-in": "Opt-in", "plan-bound": "Plan-bound" };

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1]?.replace(/&quot;/g, '"');
}

/** Turns the few MDX components back into plain Markdown, outside code blocks only. */
function mdxToMarkdown(body: string, { locale, plans }: DocsLanguage = ENGLISH_DOCS): string {
  const parts = body.split(/^(`{3,}[^\n]*\n[\s\S]*?^`{3,}[ \t]*$)/m);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) {
        // A fenced block: keep it, but drop our meta (title, line marks) the reader does not need.
        return part.replace(/^(`{3,})(\w*)[^\n]*/, "$1$2");
      }
      return part
        .replace(/<PlanLimitsTable\s*\/>/g, () => {
          const header = planLimitHeader(plans);
          return [header, header.map(() => "---"), ...planLimitRows(plans, locale)].map((r) => `| ${r.join(" | ")} |`).join("\n");
        })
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

/** The sections of a body, in order: the text before the first heading, then one per h2 and h3 with the anchor the rendered page gives it. */
function sectionsOf(body: string, language: DocsLanguage): Array<{ anchor?: string; title: string; text: string }> {
  // Walk the original body for explicit ids, the twin for the text.
  const explicitIds = new Map<number, string>();
  let inFence = false;
  let hIndex = 0;
  for (const line of body.split("\n")) {
    if (/^`{3,}/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const h = /^(#{2,3})\s+(.*)$/.exec(line);
    if (h) {
      const m = /\\\{#([a-z0-9-]+)\\\}\s*$/.exec(h[2]);
      if (m) explicitIds.set(hIndex, m[1]);
      hIndex++;
    }
  }
  const sections: Array<{ anchor?: string; title: string; text: string }> = [{ title: "", text: "" }];
  const seen = new Map<string, number>();
  inFence = false;
  hIndex = 0;
  for (const line of mdxToMarkdown(body, language).split("\n")) {
    if (/^`{3,}/.test(line)) inFence = !inFence;
    const h = inFence ? null : /^(#{2,3})\s+(.*)$/.exec(line);
    if (h) {
      const title = plain(h[2].replace(/\(Preview\)|\(Opt-in\)|\(Plan-bound[^)]*\)/g, ""));
      let anchor = explicitIds.get(hIndex) ?? (slugifyHeading(title) || "section");
      const count = seen.get(anchor) ?? 0;
      seen.set(anchor, count + 1);
      if (count > 0 && !explicitIds.has(hIndex)) anchor = `${anchor}-${count}`;
      hIndex++;
      sections.push({ anchor, title, text: "" });
    } else sections[sections.length - 1].text += `${line}\n`;
  }
  return sections;
}

/**
 * One record per page section (h2 and h3). For another language: the text the reader sees, so a page without a
 * translation is in English and says so (`lang`), and a translated one is also found by its English words.
 */
export async function docsSearchRecords(locale: string = DEFAULT_LOCALE): Promise<SearchRecord[]> {
  const tree = await translatorFor(locale, "docs.tree");
  const records: SearchRecord[] = [];
  for (const english of DOCS_PAGES) {
    const page = docsPageIn(english, locale);
    const language = await docsLanguage(page.slug, locale);
    const group = tree(`groups.${treeKey(page.group)}` as Parameters<typeof tree>[0]);
    const translated = language.locale !== DEFAULT_LOCALE;
    const inEnglish = translated ? new Map(sectionsOf(docsBody(page.slug), ENGLISH_DOCS).map((s) => [s.anchor, s.title])) : null;
    for (const { anchor, title, text } of sectionsOf(docsBody(page.slug, language), language)) {
      const keywords = [...(anchor ? [] : [...page.keywords, ...(translated ? [...english.keywords, english.heading] : [])]), ...(anchor ? [inEnglish?.get(anchor) ?? ""] : [])].filter(Boolean).join(" ");
      // A long section becomes several records, so none of its text is cut off and unsearchable.
      chunkText(plain(text)).forEach((chunk, i) => {
        if (!chunk && (i > 0 || anchor)) return;
        records.push({
          href: page.href,
          ...(anchor ? { anchor } : {}),
          page: page.heading,
          group,
          title: title || page.heading,
          text: chunk,
          ...(i === 0 && keywords ? { keywords } : {}),
          ...(translated || locale === DEFAULT_LOCALE ? {} : { lang: DEFAULT_LOCALE }),
        });
      });
    }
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
