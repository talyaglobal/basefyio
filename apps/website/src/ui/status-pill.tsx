import { LocaleAnchor, LocaleLink } from "./locale-link";
import { cx } from "./cx";
import pill from "./pill.module.css";

/**
 * The overall state of the service, as the status summary gives it. "unknown" when the status
 * API did not answer: the pill turns neutral and says so; it never guesses "operational".
 */
export type ServiceState = "operational" | "degraded" | "outage" | "maintenance" | "unknown";

export interface StatusPillProps {
  state: ServiceState;
  /** The words, from the caller: "All systems operational", "Status unavailable". */
  label: string;
  /** The status page. Without it the pill is plain text. */
  href?: string;
  /** "page" (default), or "stage" on the cobalt stage. */
  tone?: "page" | "stage";
  className?: string;
}

const DOT: Record<ServiceState, string> = {
  operational: "text-success-text",
  degraded: "text-warning-text",
  outage: "text-danger-text",
  maintenance: "text-brand-text",
  unknown: "text-faint",
};

/**
 * A dot and a label for the live service state, in a pill. Presentational: the caller fetches the
 * status summary and passes the state and the words. On the stage the dot sits in a light ring so
 * every state reads on the cobalt.
 */
export function StatusPill({ state, label, href, tone = "page", className }: StatusPillProps) {
  const stage = tone === "stage";
  const cls = cx(
    cx(pill.pill, "inline-flex h-7 items-center gap-2 whitespace-nowrap border pl-2.5 pr-3 text-body-sm font-medium"),
    stage ? "border-stage-muted/30 bg-stage-chip text-stage-foreground" : "border-border bg-background text-foreground",
    href &&
      cx(
        "transition-colors duration-fast ease-site",
        stage ? "hover:border-stage-muted/60" : "hover:border-border-strong hover:bg-subtle",
      ),
    className,
  );
  const content = (
    <>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 10 10" width="10" height="10" className={cx("shrink-0", DOT[state])}>
        {stage ? <circle cx="5" cy="5" r="5" className="fill-stage-foreground" /> : null}
        <circle cx="5" cy="5" r={stage ? 3.25 : 4} fill="currentColor" />
      </svg>
      <span>{label}</span>
    </>
  );
  if (!href) return <span className={cls}>{content}</span>;
  if (href.startsWith("/") && !href.startsWith("//")) {
    return (
      <LocaleLink href={href} className={cls}>
        {content}
      </LocaleLink>
    );
  }
  return (
    <LocaleAnchor href={href} className={cls}>
      {content}
    </LocaleAnchor>
  );
}
