import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { Translator } from "@/i18n/translator";
import { frameText, type TextLanguage } from "@/lib/i18n/text-language";
import { CopyButton } from "./copy-button";
import { cx } from "./cx";
import { highlight, type CodeLanguage } from "./highlight";

/** Names, the same in every language. */
const LANGUAGE_NAME: Record<Exclude<CodeLanguage, "bash" | "text">, string> = {
  sql: "SQL",
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  json: "JSON",
  http: "HTTP",
  python: "Python",
  go: "Go",
  dart: "Dart",
  swift: "Swift",
  kotlin: "Kotlin",
  yaml: "YAML",
};

/** What a block of this language is called above the code; `t` is a translator of "ui.code". */
export function languageName(lang: CodeLanguage, t: Translator<"ui.code">): string {
  if (lang === "bash") return t("terminal");
  if (lang === "text") return t("text");
  return LANGUAGE_NAME[lang];
}

export interface CodeBlockProps {
  code: string;
  lang: CodeLanguage;
  /** The title row: a file name, "Request", "Response". Defaults to the language name. */
  title?: ReactNode;
  /** The language of `title` where it is one of the site's words inside a body in another language. The language name is marked by itself. */
  titleLanguage?: TextLanguage;
  /** Show the copy button (default). Turn off for output the reader would not paste. */
  copy?: boolean;
  /** Hide the title row entirely. Also hides the copy button. */
  bare?: boolean;
  /** 1-based line numbers to mark with the selection fill, e.g. the lines a step changes. */
  highlightLines?: number[];
  /** The block's ground: "subtle" (default) on the page, "paper" (the page ground) on a tinted panel. */
  ground?: "subtle" | "paper";
  /**
   * Draw the block's own edge, corners and ground (default). Off inside a frame that already has
   * them (CodeWindow): the code then sits on its parent's ground.
   */
  frame?: boolean;
  /** Analytics event sent when the copy button is used. */
  copyEvent?: { name: string; params?: Record<string, string> };
  className?: string;
}

/**
 * A block of code, highlighted on the server at render time with shiki. Colours come only from
 * the --syntax-* variables, so the block follows its light or dark scope with no second render
 * and no client JavaScript; the copy button is the only client island. Long lines scroll
 * sideways; nothing wraps. No window dots, no typing animation, no line numbers. Marked lines
 * (highlightLines) get the selection fill.
 */
export async function CodeBlock({
  code,
  lang,
  title,
  titleLanguage,
  copy = true,
  bare = false,
  highlightLines,
  ground = "subtle",
  frame = true,
  copyEvent,
  className,
}: CodeBlockProps) {
  const [lines, t, locale] = await Promise.all([highlight(code, lang), getTranslations("ui.code"), getLocale()]);
  const language = languageName(lang, t);
  const label = title ?? language;
  const marked = new Set(highlightLines ?? []);
  const labelLanguage = title === undefined ? frameText(locale) : titleLanguage;

  return (
    <div
      className={cx(
        "min-w-0 overflow-hidden",
        frame && "rounded-[8px] border border-border",
        frame && (ground === "paper" ? "bg-background" : "bg-subtle"),
        className,
      )}
    >
      {bare ? null : (
        <div className="flex h-9 items-center justify-between gap-3 border-b border-border pl-4 pr-1.5">
          <span className="min-w-0 truncate text-body-sm font-medium text-muted-foreground" {...labelLanguage}>{label}</span>
          {copy ? <CopyButton text={code.replace(/\n+$/, "")} subject={language} event={copyEvent} /> : null}
        </div>
      )}
      {/* Focusable so a keyboard can scroll long lines; a named group, since a bare pre cannot carry a
          label. The ring is drawn inside: the rounded frame clips anything outside it. */}
      <pre
        className="overflow-x-auto px-4 py-3 text-code text-foreground focus-visible:outline-offset-[-2px]"
        tabIndex={0}
        role="group"
        aria-label={typeof label === "string" ? label : language}
        {...labelLanguage}
        // Code reads from left to right in every language.
        dir={frameText(locale).dir === "rtl" ? "ltr" : labelLanguage?.dir}
      >
        <code>
          {lines.map((line, i) => {
            const tokens = line.map((t, j) =>
              t.color || t.italic ? (
                <span key={j} style={t.italic ? { color: t.color, fontStyle: "italic" } : { color: t.color }}>
                  {t.content}
                </span>
              ) : (
                t.content
              ),
            );
            // With marked lines every line is its own block, so a fill can run the full width.
            if (marked.size) {
              return (
                <span key={i} className={cx("-mx-4 block min-h-[1lh] px-4", marked.has(i + 1) && "bg-selected")}>
                  {tokens}
                </span>
              );
            }
            return (
              <span key={i}>
                {i > 0 ? "\n" : null}
                {tokens}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
