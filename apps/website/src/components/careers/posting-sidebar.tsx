import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { PublicPosting } from "@/lib/platform-data";
import { Button } from "@/ui/button";
import type { ApiText } from "./api-text";
import { formatDate } from "@/lib/i18n/dates";

function Row({ label, children, valueLanguage }: { label: string; children: ReactNode; valueLanguage?: ApiText }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border py-3 first:pt-0 last:border-b-0">
      <dt className="text-body-sm text-muted-foreground">{label}</dt>
      <dd className="text-body text-foreground" {...valueLanguage}>
        {children}
      </dd>
    </div>
  );
}

/** The side card of a posting: the facts the posting states, and the Apply button. */
export function PostingSidebar({
  posting,
  accepting,
  applyHref,
  apiText,
}: {
  posting: PublicPosting;
  accepting: boolean;
  applyHref: string;
  /** Marks the values the API delivers on a page in another language. */
  apiText: ApiText;
}) {
  const locale = useLocale();
  const t = useTranslations("careers.sidebar");
  const common = useTranslations("careers.common");
  const labels = useTranslations("careers.labels");
  return (
    <div className="flex flex-col gap-5 rounded-lg border border-border bg-background p-5 shadow-soft">
      <h2 className="text-title-sm font-semibold text-foreground">{t("title")}</h2>
      <dl className="flex flex-col">
        <Row label={t("team")} valueLanguage={apiText}>{posting.team}</Row>
        {posting.location ? <Row label={t("location")} valueLanguage={apiText}>{posting.location}</Row> : null}
        {posting.workMode ? <Row label={t("workMode")}>{labels(`workMode.${posting.workMode}`)}</Row> : null}
        {posting.employmentType ? <Row label={t("employmentType")}>{labels(`employment.${posting.employmentType}`)}</Row> : null}
        {posting.compensation ? <Row label={t("compensation")} valueLanguage={apiText}>{posting.compensation}</Row> : null}
        {posting.publishedAt ? (
          <Row label={t("posted")}>
            <time dateTime={posting.publishedAt}>{formatDate(posting.publishedAt, locale)}</time>
          </Row>
        ) : null}
        {posting.closesAt ? (
          <Row label={t("closes")}>
            <time dateTime={posting.closesAt}>{formatDate(posting.closesAt, locale)}</time>
          </Row>
        ) : null}
      </dl>
      {accepting ? (
        <Button href={applyHref} variant="primary" size="lg" className="w-full">
          {posting.openApplication ? common("sendOpen") : t("apply")}
        </Button>
      ) : (
        <p className="text-body text-muted-foreground">{common("notTaking")}</p>
      )}
    </div>
  );
}

/** Below lg the Apply button sticks to the bottom of the screen. */
export function ApplyBar({ title, accepting, applyHref, apiText }: { title: string; accepting: boolean; applyHref: string; apiText: ApiText }) {
  const t = useTranslations("careers.sidebar");
  if (!accepting) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background px-6 py-3 lg:hidden">
      <div className="mx-auto flex max-w-6xl items-center gap-4">
        <p className="min-w-0 flex-1 truncate text-body font-medium text-foreground" {...apiText}>
          {title}
        </p>
        <Button href={applyHref} variant="primary" size="lg" className="shrink-0">
          {t("barApply")}
        </Button>
      </div>
    </div>
  );
}
