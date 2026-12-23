/**
 * The posting pages mix translated frame text with English text delivered by the API (title, body,
 * location, team). On a page in another language only the delivered pieces are marked
 * `lang="en" dir="ltr"`; in English nothing is added. No runtime imports beyond React, so
 * `node --test` runs it as is.
 */
import { createElement, type ReactNode } from "react";
import type { PublicPosting } from "../../lib/platform-data";
import type { PostingLabels } from "./posting";

/** What `bodyLanguage()` returns: empty on a page in the language of the text. */
export type ApiText = { lang?: string; dir?: "ltr" };

/** Stands where the delivered value goes, so the sentence around it can be cut in two. */
const SLOT = "\u0000";

/** A delivered value: itself, or in a marked element on a page in another language. */
export function delivered(value: string, attrs: ApiText): ReactNode {
  return attrs.lang ? createElement("span", { ...attrs, key: value }, value) : value;
}

/** A translated sentence with a delivered value inside it; only the value is marked. */
export function inSentence(sentence: (value: string) => string, value: string, attrs: ApiText): ReactNode {
  if (!attrs.lang) return sentence(value);
  const [before, after = ""] = sentence(SLOT).split(SLOT);
  return [before, delivered(value, attrs), after];
}

/** `metaParts()` as one line, with the delivered team and location marked; null when there is nothing. */
export function metaLine(p: PublicPosting, t: PostingLabels, attrs: ApiText): ReactNode {
  const mode = p.workMode ? t(`workMode.${p.workMode}`) : null;
  const location =
    p.location && mode
      ? inSentence((value) => t("locationMode", { location: value, mode }), p.location, attrs)
      : p.location
        ? delivered(p.location, attrs)
        : mode;
  const parts: ReactNode[] = [
    p.team ? delivered(p.team, attrs) : null,
    location,
    p.employmentType ? t(`employment.${p.employmentType}`) : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  if (!attrs.lang) return parts.join(" · ");
  return parts.map((part, i) => createElement("span", { key: i }, i > 0 ? " · " : null, part));
}
