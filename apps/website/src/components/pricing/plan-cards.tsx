import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Translator } from "@/i18n/translator";
import { getLocale, getTranslations } from "next-intl/server";
import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  type PublicPlan,
} from "@/lib/platform-data";
import { AssessmentModal } from "@/components/enterprise/assessment-modal";
import { clientMessages } from "@/lib/i18n/client-messages";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { ENTERPRISE } from "@/lib/content/plan-facts";
import { formatUsd } from "@/lib/i18n/numbers";
import type { LaunchView } from "@/lib/launch-pricing-core";
import { getPublicApiUrl, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";

/** A key of `pricing.limitNames` and the value in the reader's format. */
type LimitRow = readonly [name: LimitName, value: string];
type LimitName = "projects" | "databaseSize" | "fileStorage" | "bandwidth" | "apiRequests" | "activeUsers";

/** The six limits a card shows; the full list is in the limits table. */
function keyLimits(
  p: Pick<PublicPlan, "maxProjects" | "maxDbSizeBytes" | "maxStorageBytes" | "maxBandwidthBytes" | "maxApiRequests" | "maxMau">,
  t: Translator<"pricing">,
  locale: string,
): LimitRow[] {
  return [
    ["projects", formatPlanCount(p.maxProjects, t, locale)],
    ["databaseSize", formatPlanBytes(p.maxDbSizeBytes, t, locale)],
    ["fileStorage", formatPlanBytes(p.maxStorageBytes, t, locale)],
    ["bandwidth", formatPlanBytes(p.maxBandwidthBytes, t, locale)],
    ["apiRequests", formatPlanCount(p.maxApiRequests, t, locale)],
    ["activeUsers", formatPlanCount(p.maxMau, t, locale)],
  ];
}

const GIB = 1024 ** 3;

/** What the Enterprise starting price includes (plan-facts.json; ENTERPRISE_PLAN in platform-api). */
export const enterpriseStartingLimits = (t: Translator<"pricing">, locale: string): readonly LimitRow[] =>
  keyLimits(
    {
      maxProjects: ENTERPRISE.limits.maxProjects,
      maxDbSizeBytes: ENTERPRISE.limits.databaseGb * GIB,
      maxStorageBytes: ENTERPRISE.limits.fileStorageGb * GIB,
      maxBandwidthBytes: ENTERPRISE.limits.egressGbPerMonth * GIB,
      maxApiRequests: ENTERPRISE.limits.apiRequestsPerMonth,
      maxMau: ENTERPRISE.limits.monthlyActiveUsers,
    },
    t,
    locale,
  );

/**
 * The plans with sentences of their own under `pricing.cards`: `audience` (who the plan is for),
 * `includes` (what it has beside its limits; AI_PLAN_NAMES and EMBEDDING_PLAN_NAMES in
 * platform-api) and `needMore` (where to go when the limits are not enough; usage past a limit is
 * never billed, docs/pricing-and-limits).
 */
const CARD_PLANS = ["free", "pro", "enterprise"] as const;
const cardPlan = (name: string) => CARD_PLANS.find((plan) => plan === name);

/**
 * One card per plan: name, who it is for, price with its unit, six limits, one button. The Pro card
 * is picked out with a brand edge. Limits apply to the whole organization. The Enterprise card
 * closes the list with its own starting price and limits. Used on /pricing and on the home page.
 */
export function PlanCards({ plans, launch }: { plans: PublicPlan[]; launch: LaunchView }) {
  const t = useTranslations("pricing.cards");
  const pricing = useTranslations("pricing");
  const locale = useLocale();
  return (
    <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:gap-5">
      {plans.map((p) => {
        const pro = p.name === "pro";
        const free = p.priceMonthly === 0;
        const known = cardPlan(p.name);
        return (
          <li
            key={p.id}
            className={cx(
              "flex min-w-0 flex-col rounded-lg border bg-background p-6 shadow-soft-sm lg:max-xl:p-4",
              pro ? "border-primary" : "border-border",
            )}
          >
            <CardHead name={p.displayName} audience={known ? t(`audience.${known}`) : undefined} launch={pro && launch.active} />
            <p className="mt-5 flex flex-wrap items-baseline gap-x-1.5">
              {t.rich("price", {
                price: formatPlanPrice(p.priceMonthly, locale),
                amount: (words) => <Price>{words}</Price>,
                regular: () =>
                  pro && launch.active ? (
                    <RegularPrice label={t("regularPrice")} title={t("regularPriceTitle")} usdPerMonth={launch.proRegularUsd} />
                  ) : null,
                unit: (words) => <span className="text-body text-muted-foreground">{words}</span>,
              })}
            </p>
            <p className="mt-1 text-body text-muted-foreground">
              {free ? t("noCard") : pro && launch.active ? t("startingLimits") : t("flatPrice")}
            </p>
            <Limits rows={keyLimits(p, pricing, locale)} />
            {known ? <p className="mt-4 text-body text-foreground">{t(`includes.${known}`)}</p> : null}
            {known ? <p className="mt-2 text-body text-muted-foreground">{t(`needMore.${known}`)}</p> : null}
            <div className="mt-auto pt-6">
              <Button href={signupUrl(p.name)} variant={pro ? "primary" : "secondary"} size="lg" className="w-full">
                {free ? t("start") : t("choose", { plan: p.displayName })}
              </Button>
            </div>
          </li>
        );
      })}
      <EnterpriseCard launch={launch} />
    </ul>
  );
}

function CardHead({ name, audience, launch }: { name: string; audience?: string; launch: boolean }) {
  const t = useTranslations("pricing.cards");
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-title-sm text-foreground">{name}</h3>
        {launch ? <p className="text-body font-medium text-brand-text">{t("launchBadge")}</p> : null}
      </div>
      {audience ? <p className="mt-2 text-body text-muted-foreground">{audience}</p> : null}
    </>
  );
}

function Price({ children }: { children: ReactNode }) {
  return <span className="text-site-h1 font-semibold tabular-nums text-foreground">{children}</span>;
}

/** The price after the launch, struck through beside the launch price. */
function RegularPrice({ label, title, usdPerMonth }: { label: string; title: string; usdPerMonth: number }) {
  return (
    <s className="text-prose font-normal tabular-nums text-faint" title={title}>
      <span className="sr-only">{label} </span>
      {formatUsd(usdPerMonth, useLocale())}
    </s>
  );
}

function Limits({ rows }: { rows: readonly LimitRow[] }) {
  const t = useTranslations("pricing.limitNames");
  return (
    <dl className="mt-6 border-t border-border">
      {rows.map(([name, value]) => (
        <div key={name} className="flex items-baseline justify-between gap-4 border-b border-border py-2.5">
          <dt className="text-body text-muted-foreground">{t(name)}</dt>
          <dd className="whitespace-nowrap text-body font-medium tabular-nums text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The Enterprise card: a starting price with the limits it includes, chosen like Pro, and the
 * assessment (in a dialog) for anyone who needs more. While launch pricing runs, the regular
 * starting price stands struck through beside the launch price.
 */
export async function EnterpriseCard({ launch }: { launch: LaunchView }) {
  const [t, modal, pricing, locale] = await Promise.all([
    getTranslations("pricing.cards"),
    getTranslations("enterprise.modal"),
    getTranslations("pricing"),
    getLocale(),
  ]);
  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-border bg-background p-6 shadow-soft-sm lg:max-xl:p-4 md:max-lg:col-span-2">
      <CardHead name={ENTERPRISE.name} audience={t("audience.enterprise")} launch={launch.active} />
      <p className="mt-5 flex flex-wrap items-baseline gap-x-1 xl:gap-x-1.5">
        {t.rich("enterprisePrice", {
          price: formatUsd(launch.enterpriseFromUsd, locale),
          from: (words) => <span className="text-body text-muted-foreground">{words}</span>,
          amount: (words) => <Price>{words}</Price>,
          regular: () =>
            launch.active ? (
              <RegularPrice
                label={t("regularStartingPrice")}
                title={t("regularStartingPriceTitle")}
                usdPerMonth={launch.enterpriseRegularFromUsd}
              />
            ) : null,
          unit: (words) => <span className="text-body text-muted-foreground">{words}</span>,
        })}
      </p>
      <p className="mt-1 text-body text-muted-foreground">{t("startingLimits")}</p>
      <Limits rows={enterpriseStartingLimits(pricing, locale)} />
      <p className="mt-4 text-body text-foreground">{t("includes.enterprise")}</p>
      <p className="mt-2 text-body text-muted-foreground">
        {t("needMore.enterprise")}
      </p>
      <div className="mt-auto flex flex-col gap-3 pt-6">
        <Button href={signupUrl("enterprise")} variant="primary" size="lg" className="w-full">
          {t("choose", { plan: ENTERPRISE.name })}
        </Button>
        <AssessmentModal
          apiUrl={getPublicApiUrl()}
          contactEmail={CONTACT_EMAIL}
          messages={await clientMessages(["ui.field", "ui.errorSummary", "ui.countedTextarea", "enterprise.form"])}
          text={{ button: modal("button"), title: modal("title"), intro: modal("intro"), close: modal("close"), loading: modal("loading") }}
        />
      </div>
    </li>
  );
}
