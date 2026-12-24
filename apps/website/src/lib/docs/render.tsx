import "server-only";
import { compileMDX } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import type { ReactElement } from "react";
import { DEFAULT_LOCALE } from "@basefyio/i18n";
import { docsMdxComponents } from "@/components/docs/mdx-components";
import { keep } from "@/lib/keep";
import { rehypeToc, remarkDocs, type TocEntry } from "./plugins";
import { docsBody, docsLanguage, type DocsLanguage } from "./source";

interface RenderedDoc {
  /** The page's opening paragraph, shown under the title as its lead (null when the page opens otherwise). */
  lead: ReactElement | null;
  content: ReactElement;
  toc: TocEntry[];
}

/** Splits off the opening paragraph: plain text that is not a heading, list, table, quote, code or component. */
export function splitLead(body: string): { lead: string | null; rest: string } {
  const trimmed = body.replace(/^\s+/, "");
  const end = trimmed.search(/\n[ \t]*\n/);
  const first = end < 0 ? trimmed : trimmed.slice(0, end);
  if (!first || /^([#>|<`*+-]|\d+\.\s)/.test(first)) return { lead: null, rest: body };
  return { lead: first, rest: end < 0 ? "" : trimmed.slice(end) };
}

async function compileSource(source: string, toc: TocEntry[], language: DocsLanguage): Promise<ReactElement> {
  const { content } = await compileMDX({
    source,
    components: docsMdxComponents(language),
    options: {
      // The pages hold no JavaScript expressions; keep them blocked.
      blockJS: true,
      mdxOptions: {
        remarkPlugins: [remarkGfm, remarkDocs],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        rehypePlugins: [[rehypeToc as any, { toc }]],
      },
    },
  });
  return content;
}

async function compile(body: string, language: DocsLanguage): Promise<RenderedDoc> {
  const toc: TocEntry[] = [];
  const { lead, rest } = splitLead(body);
  const [leadContent, content] = await Promise.all([lead ? compileSource(lead, [], language) : null, compileSource(rest, toc, language)]);
  return { lead: leadContent, content, toc };
}

/**
 * Compiled pages by language and body; a body changes only with a release and the installation's addresses. English
 * keeps every page. The other languages share TRANSLATED_PAGES places: with every page kept in
 * twelve languages the process ran out of heap in the 512 MB its container has.
 */
const TRANSLATED_PAGES = 40;
const languages = new Map<string, DocsLanguage>();
const fromKey = (key: string) => {
  const end = key.indexOf("\n");
  return compile(key.slice(end + 1), languages.get(key.slice(0, end))!);
};
const english = keep(100, fromKey);
const translated = keep(TRANSLATED_PAGES, fromKey);

/** The page body as React, in `locale` where it is translated and in English otherwise, and its h2/h3 list for "On this page". */
export async function renderDoc(slug: string, locale: string): Promise<RenderedDoc> {
  const language = await docsLanguage(slug, locale);
  const body = docsBody(slug, language);
  if (process.env.NODE_ENV === "development") return compile(body, language);
  if (!languages.has(language.locale)) languages.set(language.locale, language);
  return (language.locale === DEFAULT_LOCALE ? english : translated)(`${language.locale}\n${body}`);
}
