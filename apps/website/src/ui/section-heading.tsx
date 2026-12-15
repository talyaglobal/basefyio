import type { ReactNode } from "react";
import { cx } from "./cx";

export interface SectionHeadingProps {
  /** The section's h2 (or h3): plain navy, sentence case, no two-tone. */
  title: ReactNode;
  /** One or two sentences under (or beside) the heading. */
  lead?: ReactNode;
  /**
   * "stacked" (default): heading, then lead, in one column of at most 44rem.
   * "split": from lg, the heading on the left and the lead on the right, on one baseline row.
   */
  layout?: "stacked" | "split";
  level?: 2 | 3;
  /** Anchor for the heading (the section's aria-labelledby). */
  id?: string;
  /** Actions after the lead (a link to the full list): sits under the lead in both layouts. */
  actions?: ReactNode;
  className?: string;
}

/**
 * The head of a marketing section: h2 at 28/34 below md and 36/42 from md, a lead in secondary
 * text at 17/28 (19/30 from md). The section puts 48px between this and its content.
 */
export function SectionHeading({ title, lead, layout = "stacked", level = 2, id, actions, className }: SectionHeadingProps) {
  const Tag = `h${level}` as const;
  const heading = (
    <Tag id={id} className="max-w-[40rem] text-balance text-site-h2 font-semibold text-foreground md:text-site-h2-lg">
      {title}
    </Tag>
  );
  const side =
    lead || actions ? (
      <div className="flex max-w-[36rem] flex-col gap-4">
        {lead ? <p className="text-pretty text-prose-lg text-muted-foreground md:text-lead">{lead}</p> : null}
        {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
      </div>
    ) : null;

  if (layout === "split") {
    return (
      <div className={cx("grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-end lg:gap-12", className)}>
        {heading}
        {side}
      </div>
    );
  }
  return (
    <div className={cx("flex flex-col gap-4", className)}>
      {heading}
      {side}
    </div>
  );
}
