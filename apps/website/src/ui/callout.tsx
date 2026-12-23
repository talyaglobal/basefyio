import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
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
  className?: string;
  children: ReactNode;
}

/**
 * A rule on the left and a label word, then the text. No fill, no icon, no box: it reads as a
 * marked paragraph of the same page, not a card dropped on it.
 */
export function Callout({ tone = "note", label, className, children }: CalloutProps) {
  const t = useTranslations("ui.callout");
  const s = STYLE[tone];
  const word = label ?? t(tone);
  return (
    // role="note", not <aside>: an aside is a complementary landmark, and a page of callouts
    // would fill the landmark list with them.
    <div role="note" className={cx("border-l-2 pl-4", s.rule, className)} aria-label={word}>
      <p className={cx("text-body-sm font-semibold", s.label)}>{word}</p>
      <div className="mt-1 text-body text-foreground [&>*+*]:mt-2">{children}</div>
    </div>
  );
}
