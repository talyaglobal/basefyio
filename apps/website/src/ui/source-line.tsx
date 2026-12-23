import { useLocale, useTranslations } from "next-intl";
import type { HTMLAttributes, ReactNode } from "react";
import { frameText, type TextLanguage } from "@/lib/i18n/text-language";
import { cx, requireText } from "./cx";
import { Link } from "./link";

/** Where a number, table, response or screenshot comes from. */
export interface Source {
  /** What it is: "GET /api/billing/plans", "Status API, last 90 days", "basefyio-js 1.4.0 README". */
  label: string;
  /** Where the reader can check it. */
  href?: string;
  /** The language of the label, when it is record text without a translation. */
  language?: TextLanguage;
}

/** What the date says, and its message in ui.sourceLine. */
const DATE_MESSAGE = {
  "As of": "asOf",
  Read: "read",
  Recorded: "recorded",
  Written: "written",
  "Last reviewed": "lastReviewed",
} as const;

export type SourceDateLabel = keyof typeof DATE_MESSAGE;

export interface SourceLineProps extends Omit<HTMLAttributes<HTMLParagraphElement>, "children"> {
  source: Source;
  /** ISO date (YYYY-MM-DD) or date-time of the reading or recording. */
  date?: string;
  /** What happened on the date. A new one needs a message in ui.sourceLine. Default "As of". */
  dateLabel?: SourceDateLabel;
}

/** Shows an ISO date as YYYY-MM-DD: unambiguous in every locale. */
export function isoDay(value: string): string {
  return value.slice(0, 10);
}

/**
 * The plain line under a table, figure or response that says where it comes from:
 * "Source: GET /api/billing/plans · Read 2026-12-14". 13/20, secondary text, the label links.
 * An empty label throws during rendering, so a static build fails rather than ship an unsourced figure.
 */
export function SourceLine({ source, date, dateLabel = "As of", className, ...rest }: SourceLineProps) {
  const t = useTranslations("ui.sourceLine");
  const label = requireText(source?.label, "SourceLine source.label");
  return (
    <p className={cx("text-body-sm text-muted-foreground", className)} {...frameText(useLocale())} {...rest}>
      {t.rich("source", {
        source: label,
        link: (words: ReactNode) => (source.href ? <Link href={source.href} {...source.language}>{words}</Link> : <span {...source.language}>{words}</span>),
      })}
      {date ? (
        <>
          <span aria-hidden="true"> · </span>
          <span className="whitespace-nowrap">
            {t.rich(DATE_MESSAGE[dateLabel], { date: isoDay(date), time: (day: ReactNode) => <time dateTime={date}>{day}</time> })}
          </span>
        </>
      ) : null}
    </p>
  );
}
