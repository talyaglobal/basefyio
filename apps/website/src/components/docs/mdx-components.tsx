import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MDXComponents } from "mdx/types";
import { useLocale, useTranslations } from "next-intl";
import { Callout, type CalloutTone } from "@/ui/callout";
import { CodeBlock } from "@/ui/code-block";
import type { CodeLanguage } from "@/ui/highlight";
import { Kbd } from "@/ui/kbd";
import { ProseTable } from "@/ui/prose-table";
import { StatusLabel } from "@/ui/status-label";
import { Tabs } from "@/ui/tabs";
import { codeTabId, LANGUAGE_LABEL } from "@/lib/docs/code-tab";
import { frameText } from "@/lib/i18n/text-language";
import { docsPath, getDocsOrigin, getSiteUrl } from "@/lib/public-hosts";
import { planLimitHeader, planLimitRows } from "@/lib/docs/plans";
import type { DocsLanguage } from "@/lib/docs/source";
import { FunctionTemplate } from "./function-template";
import styles from "./docs.module.css";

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
  sql: "sql",
  json: "json",
  http: "http",
  python: "python",
  py: "python",
  go: "go",
  dart: "dart",
  swift: "swift",
  kotlin: "kotlin",
  kt: "kotlin",
  kts: "kotlin",
  yaml: "yaml",
  yml: "yaml",
};

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

/** "1,3-5" → [1, 3, 4, 5]. */
function parseLines(spec: string): number[] {
  const out: number[] = [];
  for (const part of spec.split(",")) {
    const [a, b] = part.split("-").map((n) => Number.parseInt(n, 10));
    if (!Number.isFinite(a)) continue;
    for (let n = a; n <= (Number.isFinite(b) ? b : a); n++) out.push(n);
  }
  return out;
}

interface FenceInfo {
  code: string;
  lang: CodeLanguage;
  title?: string;
  lines?: number[];
}

/** Reads what the fence said: ```ts title="client.ts" {3-4}. */
function fenceInfo(children: ReactNode): FenceInfo {
  const code = children as ReactElement<{ className?: string; children?: ReactNode; "data-meta"?: string }> | undefined;
  const props = code?.props ?? {};
  const match = /language-([\w-]+)/.exec(props.className ?? "");
  const lang = (match && LANGUAGE[match[1].toLowerCase()]) || "text";
  const meta = props["data-meta"] ?? "";
  const title = /title="([^"]*)"/.exec(meta)?.[1];
  const lines = /\{([\d,\s-]+)\}/.exec(meta)?.[1];
  return { code: textOf(props.children ?? children), lang, title, lines: lines ? parseLines(lines.replace(/\s/g, "")) : undefined };
}

/** A fenced block: highlighted on the server, with the copy button, an optional title and marked lines. */
function Pre({ children }: { children?: ReactNode }) {
  const f = fenceInfo(children);
  return <CodeBlock code={f.code} lang={f.lang} title={f.title} highlightLines={f.lines} copyEvent={{ name: "docs_code_copy", params: { language: f.lang } }} />;
}

/**
 * Several fenced blocks of the same example in different languages, shown as tabs. The choice is
 * remembered (by codeTabId) and every other tab list on the docs follows it.
 */
function CodeTabs({ children }: { children?: ReactNode }) {
  const t = useTranslations("docs.codeTabs");
  const code = useTranslations("ui.code");
  const frame = frameText(useLocale());
  const blocks = Children.toArray(children).filter(isValidElement) as ReactElement<{ children?: ReactNode }>[];
  const items = blocks.map((el, i) => {
    const f = fenceInfo(el.props.children);
    const label = f.title ?? (f.lang === "bash" ? code("terminal") : LANGUAGE_LABEL[f.lang]) ?? f.lang;
    const titleLanguage = !f.title && f.lang === "bash" ? frame : undefined;
    return {
      id: `t${i}`,
      label,
      syncId: codeTabId(f),
      content: <CodeBlock code={f.code} lang={f.lang} title={label} titleLanguage={titleLanguage} highlightLines={f.lines} />,
    };
  });
  return <Tabs label={t("label")} items={items} syncKey="docs-code-language" />;
}

function heading(Tag: "h2" | "h3") {
  return function DocsHeading({ id, children }: { id?: string; children?: ReactNode }) {
    const t = useTranslations("docs.heading");
    const frame = frameText(useLocale());
    return (
      <Tag id={id} className={styles.heading}>
        {children}
        {id ? (
          <a href={`#${id}`} className={styles.anchor} aria-label={t("link", { title: textOf(children) })} {...frame}>
            #
          </a>
        ) : null}
      </Tag>
    );
  };
}

const H2 = heading("h2");
const H3 = heading("h3");

/**
 * Links: docs pages stay on the docs host (no 308 hop), other site paths go to the apex when
 * the docs have a host of their own, anything else opens in place as a plain anchor.
 */
function A({ href = "", children }: { href?: string; children?: ReactNode }) {
  if (href.startsWith("/docs")) {
    return <LocaleLink href={docsPath(href)}>{children}</LocaleLink>;
  }
  if (href.startsWith("/") && !href.startsWith("//")) {
    return getDocsOrigin() ? <LocaleAnchor href={`${getSiteUrl()}${href}`}>{children}</LocaleAnchor> : <LocaleLink href={href}>{children}</LocaleLink>;
  }
  return <LocaleAnchor href={href}>{children}</LocaleAnchor>;
}

function DocsCallout({ tone, label, children }: { tone?: CalloutTone; label?: string; children?: ReactNode }) {
  return (
    <Callout tone={tone} label={label} labelInBody={label !== undefined}>
      {children}
    </Callout>
  );
}

/** Numbered steps: wraps an ordered list and draws its numbers as a column on the left. */
function Steps({ children }: { children?: ReactNode }) {
  return <div className={styles.steps}>{children}</div>;
}

function Status({ kind, plans }: { kind: "preview" | "opt-in" | "plan-bound"; plans?: string }) {
  return kind === "plan-bound" ? <StatusLabel kind="plan-bound" plans={plans ?? ""} /> : <StatusLabel kind={kind} />;
}

/** The plan table on Pricing & limits, from src/lib/content/plan-facts.json (checked by npm run plans:check). */
function PlanLimitsTable({ locale, plans }: DocsLanguage) {
  return (
    <ProseTable>
      <thead>
        <tr>
          {planLimitHeader(plans).map((h, i) => (
            <th key={i} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {planLimitRows(plans, locale).map(([label, ...cells]) => (
          <tr key={label}>
            <th scope="row" className="font-medium text-foreground">
              {label}
            </th>
            {cells.map((c, i) => (
              <td key={i} className="tabular-nums">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </ProseTable>
  );
}

/** `language` is the one of the page's text: the plan table and the notes of a template belong to it. */
export const docsMdxComponents = (language: DocsLanguage): MDXComponents => ({
  a: A,
  pre: Pre,
  table: ProseTable,
  h2: H2,
  h3: H3,
  kbd: ({ children }) => <Kbd>{children}</Kbd>,
  Callout: DocsCallout,
  CodeTabs,
  Steps,
  Status,
  PlanLimitsTable: () => <PlanLimitsTable {...language} />,
  FunctionTemplate: ({ id }: { id: string }) => <FunctionTemplate id={id} locale={language.locale} />,
});
