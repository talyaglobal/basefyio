import type { ReactNode } from "react";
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
import { usd, type LaunchView } from "@/lib/launch-pricing-core";
import { getPublicApiUrl, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";

type LimitRow = readonly [label: string, value: string];

/** The six limits a card shows; the full list is in the limits table. */
function keyLimits(p: Pick<PublicPlan, "maxProjects" | "maxDbSizeBytes" | "maxStorageBytes" | "maxBandwidthBytes" | "maxApiRequests" | "maxMau">): LimitRow[] {
  return [
    ["Projects", formatPlanCount(p.maxProjects)],
    ["Database size", formatPlanBytes(p.maxDbSizeBytes)],
    ["File storage", formatPlanBytes(p.maxStorageBytes)],
    ["Bandwidth per month", formatPlanBytes(p.maxBandwidthBytes)],
    ["API requests per month", formatPlanCount(p.maxApiRequests)],
    ["Monthly active users", formatPlanCount(p.maxMau)],
  ];
}

const GIB = 1024 ** 3;

/** What the Enterprise starting price includes (plan-facts.json; ENTERPRISE_PLAN in platform-api). */
export const ENTERPRISE_STARTING_LIMITS: readonly LimitRow[] = keyLimits({
  maxProjects: ENTERPRISE.limits.maxProjects,
  maxDbSizeBytes: ENTERPRISE.limits.databaseGb * GIB,
  maxStorageBytes: ENTERPRISE.limits.fileStorageGb * GIB,
  maxBandwidthBytes: ENTERPRISE.limits.egressGbPerMonth * GIB,
  maxApiRequests: ENTERPRISE.limits.apiRequestsPerMonth,
  maxMau: ENTERPRISE.limits.monthlyActiveUsers,
});

/** What Enterprise adds beside its limits (entitlement.service.ts, default-plans.ts features). */
export const ENTERPRISE_EXTRAS: readonly string[] = [
  "Everything on the Pro plan, including the AI assistant and embeddings on the platform's key",
  "Priority support",
];

/** What a plan has beside its limits, one sentence per card (AI_PLAN_NAMES and EMBEDDING_PLAN_NAMES in platform-api). */
const INCLUDES: Record<string, string> = {
  free: "The whole backend: SQL database, REST API, auth, file storage and realtime.",
  pro: "Everything on the Free plan, plus the AI assistant and embeddings on the platform's key.",
  enterprise: "Everything on the Pro plan, plus priority support.",
};

/** Where to go when a plan's limits are not enough. Usage past a limit is never billed (docs/pricing-and-limits). */
const NEED_MORE: Record<string, string> = {
  free: "Need more than these limits? Move up to Pro whenever you are ready. Usage beyond a limit is never added to the bill.",
  pro: "Need more than these limits? Choose Enterprise, or request an assessment and we quote what you need. Usage beyond a limit is never added to the bill.",
  enterprise:
    "Need more than these limits? Request an assessment and we quote the difference. Higher usage can mean a higher price, never automatically.",
};

/** Who a plan is for, one line per card. */
const AUDIENCE: Record<string, string> = {
  free: "For trying things out and small projects.",
  pro: "For apps in production.",
  enterprise: "For workloads that need higher limits.",
};

/**
 * One card per plan: name, who it is for, price with its unit, six limits, one button. The Pro card
 * is picked out with a brand edge. Limits apply to the whole organization. The Enterprise card
 * closes the list with its own starting price and limits. Used on /pricing and on the home page.
 */
export function PlanCards({ plans, launch }: { plans: PublicPlan[]; launch: LaunchView }) {
  return (
    <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:gap-5">
      {plans.map((p) => {
        const pro = p.name === "pro";
        const free = p.priceMonthly === 0;
        return (
          <li
            key={p.id}
            className={cx(
              "flex min-w-0 flex-col rounded-lg border bg-background p-6 shadow-soft-sm lg:max-xl:p-4",
              pro ? "border-primary" : "border-border",
            )}
          >
            <CardHead name={p.displayName} audience={AUDIENCE[p.name]} launch={pro && launch.active} />
            <p className="mt-5 flex flex-wrap items-baseline gap-x-1.5">
              <Price>{formatPlanPrice(p.priceMonthly)}</Price>
              {pro && launch.active ? <RegularPrice label="Regular price" usdPerMonth={launch.proRegularUsd} /> : null}
              <span className="text-body text-muted-foreground">per month</span>
            </p>
            <p className="mt-1 text-body text-muted-foreground">
              {free ? "No credit card needed" : pro && launch.active ? "With the starting limits below" : "Flat monthly price"}
            </p>
            <Limits rows={keyLimits(p)} />
            {INCLUDES[p.name] ? <p className="mt-4 text-body text-foreground">{INCLUDES[p.name]}</p> : null}
            {NEED_MORE[p.name] ? <p className="mt-2 text-body text-muted-foreground">{NEED_MORE[p.name]}</p> : null}
            <div className="mt-auto pt-6">
              <Button href={signupUrl(p.name)} variant={pro ? "primary" : "secondary"} size="lg" className="w-full">
                {free ? "Start a project" : `Choose ${p.displayName}`}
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
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-title-sm text-foreground">{name}</h3>
        {launch ? <p className="text-body font-medium text-brand-text">Launch special price</p> : null}
      </div>
      {audience ? <p className="mt-2 text-body text-muted-foreground">{audience}</p> : null}
    </>
  );
}

function Price({ children }: { children: ReactNode }) {
  return <span className="text-site-h1 font-semibold tabular-nums text-foreground">{children}</span>;
}

/** The price after the launch, struck through beside the launch price. */
function RegularPrice({ label, usdPerMonth }: { label: string; usdPerMonth: number }) {
  return (
    <s className="text-prose font-normal tabular-nums text-faint" title={`${label} after the launch`}>
      <span className="sr-only">{label} </span>
      {usd(usdPerMonth)}
    </s>
  );
}

function Limits({ rows }: { rows: readonly LimitRow[] }) {
  return (
    <dl className="mt-6 border-t border-border">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 border-b border-border py-2.5">
          <dt className="text-body text-muted-foreground">{label}</dt>
          <dd className="text-body font-medium tabular-nums text-foreground">{value}</dd>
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
  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-border bg-background p-6 shadow-soft-sm lg:max-xl:p-4 md:max-lg:col-span-2">
      <CardHead name="Enterprise" audience={AUDIENCE.enterprise} launch={launch.active} />
      <p className="mt-5 flex flex-wrap items-baseline gap-x-1 xl:gap-x-1.5">
        <span className="text-body text-muted-foreground">Starting at</span>
        <Price>{usd(launch.enterpriseFromUsd)}</Price>
        {launch.active ? (
          <RegularPrice label="Regular starting price" usdPerMonth={launch.enterpriseRegularFromUsd} />
        ) : null}
        <span className="text-body text-muted-foreground">/ month</span>
      </p>
      <p className="mt-1 text-body text-muted-foreground">With the starting limits below</p>
      <Limits rows={ENTERPRISE_STARTING_LIMITS} />
      <p className="mt-4 text-body text-foreground">{INCLUDES.enterprise}</p>
      <p className="mt-2 text-body text-muted-foreground">
        {NEED_MORE.enterprise}
      </p>
      <div className="mt-auto flex flex-col gap-3 pt-6">
        <Button href={signupUrl("enterprise")} variant="primary" size="lg" className="w-full">
          Choose Enterprise
        </Button>
        <AssessmentModal
          apiUrl={getPublicApiUrl()}
          contactEmail={CONTACT_EMAIL}
          messages={await clientMessages(["ui.field", "ui.errorSummary", "ui.countedTextarea"])}
        />
      </div>
    </li>
  );
}
