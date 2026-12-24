import { useLocale, useTranslations } from "next-intl";
import { formatPercent } from "@/lib/i18n/numbers";
import { Heading } from "@/ui/heading";

/**
 * What holds on every plan, Free included. Each line is a fact of the platform: nightly backups of
 * active projects, 14 days (project-export.service.ts runDailyAutoBackups, docs/backups), Functions
 * on every plan (entitlement-key.ts FUNCTIONS_PLAN_NAMES, opened project by project), no card on
 * Free (billing-plan-rules.ts planMustKeepCard), flat price (docs/pricing-and-limits).
 */
const BASICS = ["backend", "functions", "backups", "overage"] as const;

/** How long a nightly backup is kept (project-export.service.ts). */
const BACKUP_DAYS = 14;

export function PlanBasics() {
  const t = useTranslations("pricing.basics");
  return (
    <div className="flex flex-col gap-5 border-t border-border pt-8">
      <Heading level={2} size="title">
        {t("title")}
      </Heading>
      <dl className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
        {BASICS.map((key) => (
          <div key={key} className="flex flex-col gap-1">
            <dt className="text-prose font-semibold text-foreground">{t(`${key}.title`)}</dt>
            <dd className="text-body text-muted-foreground">{t(`${key}.text`, { days: BACKUP_DAYS })}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The education discount as the billing code grants it (student.discount). One line where it fits, wrapped where not. */
export function EducationLine({ className }: { className?: string }) {
  const t = useTranslations("pricing.education");
  return (
    <p className={className}>
      {t.rich("line", { discount: formatPercent(90, useLocale()), nowrap: (words) => <span className="whitespace-nowrap">{words}</span> })}
    </p>
  );
}
