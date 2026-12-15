import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  hasPrioritySupport,
  type PublicPlan,
} from "@/lib/platform-data";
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
export function PlanCards({
  plans,
  signupUrl,
}: {
  plans: PublicPlan[];
  signupUrl: string;
}) {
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
            <p className="mt-4 flex items-baseline gap-1.5">
              <span className="text-site-h1 font-semibold tabular-nums text-foreground">
                {formatPlanPrice(p.priceMonthly)}
              </span>
              <span className="text-body text-muted-foreground">per month</span>
            </p>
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
              href={signupUrl}
              variant={picked ? "primary" : "secondary"}
              size="lg"
              className="mt-6 w-full"
            >
              {free ? "Start free" : `Choose ${p.displayName}`}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
