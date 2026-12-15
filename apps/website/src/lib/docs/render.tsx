import "server-only";
import { compileMDX } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import type { ReactElement } from "react";
import { docsMdxComponents } from "@/components/docs/mdx-components";
import { rehypeToc, remarkDocs, type TocEntry } from "./plugins";
import { docsBody } from "./source";
import { docsVars } from "./vars";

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

/** Compiled pages, per page and per set of filled-in values (they come from the environment, so normally one set). */
const cache = new Map<string, Promise<RenderedDoc>>();

async function compileSource(source: string, toc: TocEntry[]): Promise<ReactElement> {
  const { content } = await compileMDX({
    source,
    components: docsMdxComponents,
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

async function compile(slug: string): Promise<RenderedDoc> {
  const toc: TocEntry[] = [];
  const { lead, rest } = splitLead(docsBody(slug));
  const [leadContent, content] = await Promise.all([lead ? compileSource(lead, []) : null, compileSource(rest, toc)]);
  return { lead: leadContent, content, toc };
}

/** The page body as React, and its h2/h3 list for "On this page". */
export function renderDoc(slug: string): Promise<RenderedDoc> {
  if (process.env.NODE_ENV === "development") return compile(slug);
  const key = `${slug}\n${JSON.stringify(docsVars())}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = compile(slug);
    cache.set(key, hit);
    // A failed compile is not kept: the next request tries again.
    hit.catch(() => cache.delete(key));
  }
  return hit;
}
