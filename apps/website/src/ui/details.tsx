import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./cx";

export interface DetailsProps {
  /** The question, as the reader would ask it. */
  summary: ReactNode;
  /** The answer. Plain text or Prose; no further disclosure inside. */
  children: ReactNode;
  defaultOpen?: boolean;
  /** Give the summary a heading level so a list of questions sits in the page outline (FAQ). */
  headingLevel?: 2 | 3 | 4;
  className?: string;
  /** An anchor for the answer, so a link can open it. */
  id?: string;
}

/**
 * A question and its answer, on the native <details> element: works without JavaScript, the
 * browser finds text inside closed answers, and a list of them reads as a plain list with a
 * hairline between items. The chevron turns in 150ms (off under reduced motion).
 */
export function Details({ summary, children, defaultOpen = false, headingLevel, className, id }: DetailsProps) {
  const Heading = headingLevel ? (`h${headingLevel}` as const) : null;
  const title = <span className="text-prose font-medium text-foreground">{summary}</span>;
  return (
    <details id={id} open={defaultOpen} className={cx("group border-b border-border", className)}>
      <summary className="flex cursor-pointer list-none items-start gap-2 py-3 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          size={16}
          strokeWidth={1.5}
          className="mt-[5px] shrink-0 text-faint transition-transform duration-moderate group-open:rotate-90"
        />
        {Heading ? <Heading className="contents">{title}</Heading> : title}
      </summary>
      <div className="pb-4 pl-6 text-prose text-foreground [&>*+*]:mt-3">{children}</div>
    </details>
  );
}
