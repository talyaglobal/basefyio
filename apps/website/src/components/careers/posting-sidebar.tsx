import type { ReactNode } from "react";
import type { PublicPosting } from "@/lib/platform-data";
import { Button } from "@/ui/button";
import { EMPLOYMENT_LABEL, WORK_MODE_LABEL, formatDay } from "./posting";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border py-3 first:pt-0 last:border-b-0">
      <dt className="text-body-sm text-muted-foreground">{label}</dt>
      <dd className="text-body text-foreground">{children}</dd>
    </div>
  );
}

/** The side card of a posting: the facts the posting states, and the Apply button. */
export function PostingSidebar({ posting, accepting, applyHref }: { posting: PublicPosting; accepting: boolean; applyHref: string }) {
  return (
    <div className="flex flex-col gap-5 rounded-lg border border-border bg-background p-5 shadow-soft">
      <h2 className="text-title-sm font-semibold text-foreground">The role</h2>
      <dl className="flex flex-col">
        <Row label="Team">{posting.team}</Row>
        {posting.location ? <Row label="Location">{posting.location}</Row> : null}
        {posting.workMode ? <Row label="Work mode">{WORK_MODE_LABEL[posting.workMode]}</Row> : null}
        {posting.employmentType ? <Row label="Employment type">{EMPLOYMENT_LABEL[posting.employmentType]}</Row> : null}
        {posting.compensation ? <Row label="Compensation">{posting.compensation}</Row> : null}
        {posting.publishedAt ? (
          <Row label="Posted">
            <time dateTime={posting.publishedAt}>{formatDay(posting.publishedAt)}</time>
          </Row>
        ) : null}
        {posting.closesAt ? (
          <Row label="Applications close">
            <time dateTime={posting.closesAt}>{formatDay(posting.closesAt)}</time>
          </Row>
        ) : null}
      </dl>
      {accepting ? (
        <Button href={applyHref} variant="primary" size="lg" className="w-full">
          {posting.openApplication ? "Send an open application" : "Apply for this role"}
        </Button>
      ) : (
        <p className="text-body text-muted-foreground">We are not taking applications at the moment.</p>
      )}
    </div>
  );
}

/** Below lg the Apply button sticks to the bottom of the screen. */
export function ApplyBar({ title, accepting, applyHref, lang, dir }: { title: string; accepting: boolean; applyHref: string; lang?: string; dir?: "ltr" }) {
  if (!accepting) return null;
  return (
    <div lang={lang} dir={dir} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background px-6 py-3 lg:hidden">
      <div className="mx-auto flex max-w-6xl items-center gap-4">
        <p className="min-w-0 flex-1 truncate text-body font-medium text-foreground">{title}</p>
        <Button href={applyHref} variant="primary" size="lg" className="shrink-0">
          Apply
        </Button>
      </div>
    </div>
  );
}
