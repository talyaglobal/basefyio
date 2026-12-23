import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { currentBodyLanguage } from "@/lib/i18n/server";
import { frameText } from "@/lib/i18n/text-language";
import { cx } from "./cx";

/**
 * note:    something worth knowing that the text would otherwise bury.
 * warning: an action has a consequence the reader may not expect.
 * danger:  data loss, downtime or a security exposure.
 */
export type CalloutTone = "note" | "warning" | "danger";

const STYLE: Record<CalloutTone, { rule: string; label: string }> = {
  note: { rule: "border-border-strong", label: "text-foreground" },
  warning: { rule: "border-warning", label: "text-warning-text" },
  danger: { rule: "border-danger", label: "text-danger-text" },
};

export interface CalloutProps {
  tone?: CalloutTone;
  /** Replaces the default label word ("Note", "Warning", "Danger"), e.g. "Before you restore". */
  label?: string;
  /** The label belongs to the body and is in its language (a docs page's own label), not one of the site's words. */
  labelInBody?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A rule on the left and a label word, then the text. No fill, no icon, no box: it reads as a
 * marked paragraph of the same page, not a card dropped on it.
 */
export async function Callout({ tone = "note", label, labelInBody = false, className, children }: CalloutProps) {
  const [t, locale, body] = await Promise.all([getTranslations("ui.callout"), getLocale(), currentBodyLanguage()]);
  const s = STYLE[tone];
  const word = label ?? t(tone);
  // In an English body only the label word is the reader's; the text is the body's.
  const mixed = !labelInBody && body.lang !== undefined;
  return (
    // role="note", not <aside>: an aside is a complementary landmark, and a page of callouts
    // would fill the landmark list with them.
    <div role="note" className={cx("border-l-2 pl-4", s.rule, className)} aria-label={word} {...(mixed ? frameText(locale) : null)}>
      <p className={cx("text-body-sm font-semibold", s.label)}>{word}</p>
      <div className="mt-1 text-body text-foreground [&>*+*]:mt-2" {...(mixed ? body : null)}>{children}</div>
    </div>
  );
}
