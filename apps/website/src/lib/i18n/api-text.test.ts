import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { createTranslator } from "next-intl";
import { readFileSync } from "node:fs";
import { delivered, inSentence, metaLine } from "../../components/careers/api-text.ts";

const careers = JSON.parse(readFileSync(new URL("../../../messages/en/careers.json", import.meta.url), "utf8"));
const labels = createTranslator({ locale: "en", messages: careers, namespace: "labels" as never }) as unknown as Parameters<typeof metaLine>[1];
const posting = { slug: "x", title: "T", team: "Engineering", location: "Istanbul", workMode: "HYBRID", employmentType: "FULL_TIME", compensation: null, summary: "", publishedAt: null, closesAt: null } as const;
const marked = { lang: "en", dir: "ltr" } as const;

/** The text of a node, with the marked parts in braces. */
function show(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(show).join("");
  if (isValidElement(node)) {
    const { lang, children } = (node as ReactElement<{ lang?: string; children?: ReactNode }>).props;
    return lang ? `{${show(children)}}` : show(children);
  }
  return typeof node === "string" ? node : "";
}

test("in English the delivered text stays plain strings, so the markup does not change", () => {
  assert.equal(delivered("Istanbul", {}), "Istanbul");
  assert.equal(inSentence((v) => `Apply for ${v}`, "T", {}), "Apply for T");
  assert.equal(metaLine(posting, labels, {}), "Engineering · Istanbul (Hybrid) · Full-time");
  assert.equal(metaLine({ ...posting, team: "", location: null, workMode: null, employmentType: null }, labels, {}), null);
});

test("on another language only the delivered pieces are marked", () => {
  assert.equal(show(inSentence((v) => `${v} is closed`, "T", marked)), "{T} is closed");
  assert.equal(show(metaLine(posting, labels, marked)), "{Engineering} · {Istanbul} (Hybrid) · Full-time");
});
