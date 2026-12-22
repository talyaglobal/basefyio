import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  hasPrioritySupport,
  type PublicPlan,
} from "@/lib/platform-data";
import { usd, type LaunchView } from "@/lib/launch-pricing-core";
import { signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";

/** The five limits a card shows; the full list is in the limits table. */
function keyLimits(p: PublicPlan): Array<[string, string]> {
  return [
    ["Projects", formatPlanCount(p.maxProjects)],
    ["Database size", formatPlanBytes(p.maxDbSizeBytes)],
    ["File storage", formatPlanBytes(p.maxStorageBytes)],
    ["API requests per month", formatPlanCount(p.maxApiRequests)],
    ["Monthly active users", formatPlanCount(p.maxMau)],
  ];
}

/**
 * One card per plan: name, price with its unit, five limits, one button. The Pro card is picked out
 * with a brand edge and the page's one primary button (the same plan the limits table picks out);
 * no badge, no claim. Limits apply to the whole organization, as the notes under the cards say.
 */
export function PlanCards({ plans, launch }: { plans: PublicPlan[]; launch: LaunchView }) {
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]">
      {plans.map((p) => {
        const picked = p.name === "pro";
        const free = p.priceMonthly === 0;
        return (
          <li
            key={p.id}
            className={cx(
              "flex flex-col rounded-lg border bg-background p-6 shadow-soft-sm",
              picked ? "border-primary" : "border-border",
            )}
          >
            <h3 className="text-prose font-semibold text-foreground">
              {p.displayName}
            </h3>
            {p.name === "pro" && launch.active ? <LaunchLabel endsOn={launch.endsOn} /> : null}
            <p className="mt-4 flex items-baseline gap-1.5">
              <span className="text-site-h1 font-semibold tabular-nums text-foreground">
                {formatPlanPrice(p.priceMonthly)}
              </span>
              <span className="text-body text-muted-foreground">per month</span>
            </p>
            {p.name === "pro" && launch.active ? (
              <p className="mt-1 text-body text-muted-foreground">
                Regular price {usd(launch.proRegularUsd)} per month
              </p>
            ) : null}
            <dl className="mt-6 flex-1 border-t border-border">
              {keyLimits(p).map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-baseline justify-between gap-4 border-b border-border py-2.5"
                >
                  <dt className="text-body text-muted-foreground">{label}</dt>
                  <dd className="text-body font-medium tabular-nums text-foreground">
                    {value}
                  </dd>
                </div>
              ))}
              {hasPrioritySupport(p) ? (
                <div className="flex items-baseline justify-between gap-4 border-b border-border py-2.5">
                  <dt className="text-body text-muted-foreground">Support</dt>
                  <dd className="text-body font-medium text-foreground">
                    Priority
                  </dd>
                </div>
              ) : null}
            </dl>
            <Button
              href={signupUrl(p.name)}
              variant={picked ? "primary" : "secondary"}
              size="lg"
              className="mt-6 w-full"
            >
              {free ? "Start a project" : `Choose ${p.displayName}`}
            </Button>
          </li>
        );
      })}
      <EnterpriseCard launch={launch} />
    </ul>
  );
}

/** "Launch price until 30 June 2027": no countdown, no claim beyond the date. */
function LaunchLabel({ endsOn }: { endsOn: string | null }) {
  return (
    <p className="mt-2 text-body font-medium text-brand-text">
      Launch price{endsOn ? ` until ${endsOn}` : ""}
    </p>
  );
}

/** What the Enterprise plan row grants (billing/default-plans.ts ENTERPRISE_PLAN, entitlements). */
export const ENTERPRISE_INCLUDES: readonly string[] = [
  "Limits set for your workload in a contract",
  "Priority support",
  "Everything on the Pro plan, including the AI assistant, embeddings on the platform's key and Functions",
];

/**
 * The Enterprise card: a starting price, what the plan includes, and the way to a quote. The
 * price grows with the limits needed above the starting point; it is never bought here.
 */
export function EnterpriseCard({ launch }: { launch: LaunchView }) {
  return (
    <li className="flex flex-col rounded-lg border border-border bg-background p-6 shadow-soft-sm">
      <h3 className="text-prose font-semibold text-foreground">Enterprise</h3>
      {launch.active ? <LaunchLabel endsOn={launch.endsOn} /> : null}
      <p className="mt-4 flex items-baseline gap-1.5">
        <span className="text-body text-muted-foreground">From</span>
        <span className="text-site-h1 font-semibold tabular-nums text-foreground">
          {usd(launch.enterpriseFromUsd)}
        </span>
        <span className="text-body text-muted-foreground">per month</span>
      </p>
      {launch.active ? (
        <p className="mt-1 text-body text-muted-foreground">
          Regular price from {usd(launch.enterpriseRegularFromUsd)} per month
        </p>
      ) : null}
      <ul className="mt-6 flex-1 border-t border-border">
        {ENTERPRISE_INCLUDES.map((line) => (
          <li key={line} className="border-b border-border py-2.5 text-body text-foreground">
            {line}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-body text-muted-foreground">
        The price grows with the limits you need above the starting point and is agreed in a quote.
      </p>
      <Button href="/enterprise" variant="secondary" size="lg" className="mt-6 w-full">
        Request an assessment
      </Button>
    </li>
  );
}
