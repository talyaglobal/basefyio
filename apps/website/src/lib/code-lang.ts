import type { CodeLanguage } from "@/ui/highlight";

/** Picks the highlighter for a snippet in the content data files, which carry no language tag. */
export function guessLang(code: string): CodeLanguage {
  const head = code.trimStart();
  if (/^(SELECT|INSERT|CREATE|ALTER|WITH|UPDATE|DELETE|DROP|--)\b/i.test(head) || head.startsWith("--")) return "sql";
  if (/^(npm|pnpm|yarn|npx|bun|curl|basefyio|docker|git|cd|export|\$)\b/.test(head)) return "bash";
  return "typescript";
}
