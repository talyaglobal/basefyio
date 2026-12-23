import { LocaleLink } from "@/ui/locale-link";
import { compileMDX } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import type { MDXComponents } from "mdx/types";
import type { ReactElement, ReactNode } from "react";
import { CodeBlock } from "@/ui/code-block";
import type { CodeLanguage } from "@/ui/highlight";
import { keep } from "@/lib/keep";
import { ProseTable } from "@/ui/prose-table";
import { FunctionTemplate } from "@/components/docs/function-template";

const LANGUAGE: Record<string, CodeLanguage> = {
  ts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  sh: "bash",
  bash: "bash",
  shell: "bash",
  zsh: "bash",
  sql: "sql",
  json: "json",
  http: "http",
};

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

/** A fenced block: highlighted on the server, with the copy button. */
function Pre({ children }: { children?: ReactNode }) {
  const code = children as ReactElement<{ className?: string; children?: ReactNode }> | undefined;
  const match = /language-([\w-]+)/.exec(code?.props?.className ?? "");
  const lang = (match && LANGUAGE[match[1].toLowerCase()]) || "text";
  return <CodeBlock code={textOf(code?.props?.children ?? children)} lang={lang} className="my-6" />;
}

/**
 * Element map for MDX bodies. Internal links use the locale-aware link; code and tables use the site's
 * components; everything else inherits the styles of the Prose wrapper.
 */
const components: MDXComponents = {
  a: ({ href = "", children, ...props }) => {
    const isInternal = href.startsWith("/") || href.startsWith("#");
    if (isInternal) {
      return (
        <LocaleLink href={href} {...props}>
          {children}
        </LocaleLink>
      );
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    );
  },
  pre: Pre,
  table: ProseTable,
  FunctionTemplate,
};

const compiled = keep(200, async (source) => {
  const { content } = await compileMDX({ source, components, options: { mdxOptions: { remarkPlugins: [remarkGfm] } } });
  return content;
});

/** Renders an MDX string (RSC) with GFM tables/strikethrough/autolinks. Each text is compiled once per process. */
export async function Mdx({ source }: { source: string }) {
  return compiled(source);
}
