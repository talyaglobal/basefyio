import type { HTMLAttributes } from "react";
import { cx, requireText } from "./cx";
import { Link } from "./link";

/** Where a number, table, response or screenshot comes from. */
export interface Source {
  /** What it is: "GET /api/billing/plans", "Status API, last 90 days", "basefyio-js 1.4.0 README". */
  label: string;
  /** Where the reader can check it. */
  href?: string;
}

export interface SourceLineProps extends Omit<HTMLAttributes<HTMLParagraphElement>, "children"> {
  source: Source;
  /** ISO date (YYYY-MM-DD) or date-time of the reading or recording. */
  date?: string;
  /** The verb before the date: "Recorded", "Measured", "Read". Default "As of". */
  dateLabel?: string;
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
  const label = requireText(source?.label, "SourceLine source.label");
  return (
    <p className={cx("text-body-sm text-muted-foreground", className)} {...rest}>
      <span>Source: </span>
      {source.href ? <Link href={source.href}>{label}</Link> : <span>{label}</span>}
      {date ? (
        <>
          <span aria-hidden="true"> · </span>
          <span className="whitespace-nowrap">
            {dateLabel} <time dateTime={date}>{isoDay(date)}</time>
          </span>
        </>
      ) : null}
    </p>
  );
}
