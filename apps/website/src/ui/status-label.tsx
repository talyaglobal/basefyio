import { useLocale, useTranslations } from "next-intl";
import type { HTMLAttributes, ReactNode } from "react";
import { frameText } from "@/lib/i18n/text-language";
import { cx } from "./cx";

/**
 * How available a documented feature is.
 * - preview:    works, but its interface may still change.
 * - opt-in:     off until a project turns it on.
 * - plan-bound: available only on the plans named in `plans`.
 */
export type StatusKind = "preview" | "opt-in" | "plan-bound";

/** The words, in ui.statusLabel. */
const LABEL = { preview: "preview", "opt-in": "optIn", "plan-bound": "planBound" } as const;

const TONE: Record<StatusKind, string> = {
  preview: "border-warning-border text-warning-text",
  "opt-in": "border-border-strong text-muted-foreground",
  "plan-bound": "border-border-strong text-muted-foreground",
};

interface StatusLabelBase extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  kind: StatusKind;
}

export type StatusLabelProps =
  | (StatusLabelBase & { kind: "preview" | "opt-in"; plans?: undefined })
  | (StatusLabelBase & { kind: "plan-bound"; /** e.g. "Pro and Enterprise". */ plans: string });

/**
 * A label beside a docs heading or in a reference table. Outline only (no fill), so it reads
 * as a note about the thing rather than a state of it, unlike Badge.
 */
export function StatusLabel({ kind, plans, className, ...rest }: StatusLabelProps) {
  const t = useTranslations("ui.statusLabel");
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border px-1.5 align-middle text-caption",
        TONE[kind],
        className,
      )}
      {...frameText(useLocale())}
      {...rest}
    >
      {kind === "plan-bound" && plans
        ? t.rich("planBoundTo", { plans, names: (words: ReactNode) => <span className="font-normal">{words}</span> })
        : t(LABEL[kind])}
    </span>
  );
}
