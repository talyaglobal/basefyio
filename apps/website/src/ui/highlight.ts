import { createHighlighterCore, type HighlighterCore, type ThemeRegistration } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { keep } from "@/lib/keep";

/*
 * Build-time syntax highlighting for CodeBlock. Server code only: import it from server
 * components, never from a "use client" file.
 *
 * The theme holds no colours of its own: every token colour is one of the --syntax-*
 * variables, so a block follows the light or dark scope it sits in without a second render.
 * Plain text, operators and punctuation keep the ink colour (no colour = inherit).
 */

export type CodeLanguage =
  | "sql"
  | "typescript"
  | "tsx"
  | "javascript"
  | "bash"
  | "json"
  | "http"
  | "python"
  | "go"
  | "dart"
  | "swift"
  | "kotlin"
  | "yaml"
  | "text";

const syntax = (name: "keyword" | "string" | "number" | "function" | "comment") => `hsl(var(--syntax-${name}))`;
const INK = "hsl(var(--foreground))";

const THEME: ThemeRegistration = {
  name: "basefyio",
  type: "light",
  fg: INK,
  bg: "transparent",
  colors: { "editor.foreground": INK, "editor.background": "transparent" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment", "string.quoted.docstring"], settings: { foreground: syntax("comment") } },
    { scope: ["string", "punctuation.definition.string", "markup.inline"], settings: { foreground: syntax("string") } },
    { scope: ["constant.numeric", "constant.language"], settings: { foreground: syntax("number") } },
    {
      scope: ["keyword", "keyword.other", "storage.type", "storage.modifier", "keyword.control", "variable.language.this"],
      settings: { foreground: syntax("keyword") },
    },
    {
      scope: ["entity.name.function", "support.function", "entity.name.command", "meta.function-call.generic"],
      settings: { foreground: syntax("function") },
    },
    // Back to ink: operators, JSON keys, shell arguments and options, HTTP header names.
    {
      scope: [
        "keyword.operator",
        "support.type.property-name",
        "punctuation.support.type.property-name",
        "string.unquoted.argument",
        "constant.other.option",
        "entity.name.tag.http",
        "meta.header.http",
      ],
      settings: { foreground: INK },
    },
  ],
};

const GRAMMAR: Record<Exclude<CodeLanguage, "text">, string> = {
  sql: "sql",
  typescript: "typescript",
  tsx: "tsx",
  javascript: "javascript",
  bash: "shellscript",
  json: "json",
  http: "http",
  python: "python",
  go: "go",
  dart: "dart",
  swift: "swift",
  kotlin: "kotlin",
  yaml: "yaml",
};

let highlighter: Promise<HighlighterCore> | undefined;

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [THEME],
    langs: [
      import("shiki/langs/sql.mjs"),
      import("shiki/langs/typescript.mjs"),
      import("shiki/langs/tsx.mjs"),
      import("shiki/langs/javascript.mjs"),
      import("shiki/langs/shellscript.mjs"),
      import("shiki/langs/json.mjs"),
      import("shiki/langs/http.mjs"),
      import("shiki/langs/python.mjs"),
      import("shiki/langs/go.mjs"),
      import("shiki/langs/dart.mjs"),
      import("shiki/langs/swift.mjs"),
      import("shiki/langs/kotlin.mjs"),
      import("shiki/langs/yaml.mjs"),
    ],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

/** One run of text with an optional colour (a CSS value) and italic flag. */
export interface CodeToken {
  content: string;
  color?: string;
  italic?: boolean;
}

const kept = keep(500, (key) => tokenize(key.slice(key.indexOf("\n") + 1), key.slice(0, key.indexOf("\n")) as CodeLanguage));

/** Splits code into lines of coloured tokens; "text" returns the lines unhighlighted. The result is shared: do not change it. */
export function highlight(code: string, lang: CodeLanguage): Promise<CodeToken[][]> {
  return kept(`${lang}\n${code}`);
}

async function tokenize(code: string, lang: CodeLanguage): Promise<CodeToken[][]> {
  const source = code.replace(/\n+$/, "");
  if (lang === "text") return source.split("\n").map((line) => [{ content: line }]);
  const h = await getHighlighter();
  const { tokens } = h.codeToTokens(source, { lang: GRAMMAR[lang], theme: "basefyio" });
  return tokens.map((line) =>
    line.map((t) => ({
      content: t.content,
      color: t.color && t.color !== INK ? t.color : undefined,
      // fontStyle is a bit field; 1 = italic.
      italic: typeof t.fontStyle === "number" && (t.fontStyle & 1) === 1 ? true : undefined,
    })),
  );
}
