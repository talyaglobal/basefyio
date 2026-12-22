import { ArrowRight } from "lucide-react";
import { EnterpriseCard } from "@/components/pricing/plan-cards";
import { usd, type LaunchView } from "@/lib/launch-pricing-core";
import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  type PlansReading,
  type PublicPlan,
} from "@/lib/platform-data";
import { getPublicApiUrl, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { cx } from "@/ui/cx";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { SourceLine } from "@/ui/source-line";

/** The education discount as the billing code grants it (student.discount). */
export const EDUCATION_LINE = "Education discount: 90% off the Pro plan's monthly price once you verify an academic e-mail address.";

/** The five limits a card shows, in this order; the rest are on /pricing. */
function keyLimits(plan: PublicPlan): Array<{ label: string; value: string }> {
  return [
    { label: "Projects", value: formatPlanCount(plan.maxProjects) },
    { label: "Database size", value: formatPlanBytes(plan.maxDbSizeBytes) },
    { label: "File storage", value: formatPlanBytes(plan.maxStorageBytes) },
    { label: "API requests per month", value: formatPlanCount(plan.maxApiRequests) },
    { label: "Monthly active users", value: formatPlanCount(plan.maxMau) },
  ];
}

/**
 * Block 6: a card per live plan (name, monthly price, five limits, a way in), the way to the full
 * comparison, and the notes on scope, Enterprise and the education discount. With no answer from
 * the plans endpoint the block is one sentence.
 */
export function HomePricing({ reading, launch }: { reading: PlansReading | null; launch: LaunchView }) {
  return (
    <Section id="pricing" spacing="spacious" className="bg-subtle" aria-labelledby="pricing-title" data-home-section="pricing">
      <Container className="flex flex-col gap-12">
        <SectionHeading
          id="pricing-title"
          layout="split"
          title="Pricing"
          lead="Limits apply to the whole organization, not to each project."
          actions={
            <Button href="/pricing" variant="secondary" iconEnd={ArrowRight}>
              Compare all limits
            </Button>
          }
        />
        {reading ? (
          <div className="flex flex-col gap-8">
            <ul className="grid grid-cols-1 gap-4 md:grid-cols-3 lg:gap-5">
              {reading.plans.map((plan) => {
                const pro = plan.name === "pro";
                return (
                  <li
                    key={plan.id}
                    className={cx(
                      "flex min-w-0 flex-col rounded-lg border bg-background p-6 shadow-soft-sm",
                      pro ? "border-brand-border ring-1 ring-brand-border" : "border-border",
                    )}
                  >
                    <h3 className="text-title-sm text-foreground">{plan.displayName}</h3>
                    {pro && launch.active ? (
                      <p className="mt-2 text-body font-medium text-brand-text">
                        Launch price{launch.endsOn ? ` until ${launch.endsOn}` : ""}
                      </p>
                    ) : null}
                    <p className="mt-3 flex items-baseline gap-1.5">
                      <span className="font-display text-site-h2-lg font-semibold tabular-nums text-foreground">
                        {formatPlanPrice(plan.priceMonthly)}
                      </span>
                      <span className="text-body text-muted-foreground">per month</span>
                    </p>
                    {pro && launch.active ? (
                      <p className="mt-1 text-body text-muted-foreground">
                        Regular price {usd(launch.proRegularUsd)} per month
                      </p>
                    ) : null}
                    <dl className="mt-6 flex flex-col divide-y divide-border border-y border-border">
                      {keyLimits(plan).map((l) => (
                        <div key={l.label} className="flex h-10 items-center justify-between gap-3 text-body">
                          <dt className="text-muted-foreground">{l.label}</dt>
                          <dd className="tabular-nums font-medium text-foreground">{l.value}</dd>
                        </div>
                      ))}
                    </dl>
                    <Button href={signupUrl(plan.name)} variant="secondary" size="lg" className="mt-6 w-full">
                      {plan.priceMonthly === 0 ? "Start a project" : `Choose ${plan.displayName}`}
                    </Button>
                  </li>
                );
              })}
              <EnterpriseCard launch={launch} />
            </ul>
            <div className="grid grid-cols-1 gap-4 border-t border-border pt-6 text-body text-muted-foreground md:grid-cols-3 md:gap-8">
              <p>
                Enterprise: limits set for your workload in a contract.{" "}
                <Link href="/enterprise">Request an assessment</Link>.
              </p>
              <p>{EDUCATION_LINE}</p>
              <SourceLine
                className="md:text-right"
                source={{ label: "GET /api/billing/plans", href: `${getPublicApiUrl()}/api/billing/plans` }}
                date={reading.readAt}
                dateLabel="Read"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-4">
            <p className="text-prose text-foreground">
              Plans are not available right now. See <Link href="/pricing">/pricing</Link>.
            </p>
            <Button href={signupUrl("free")} variant="primary" size="lg">
              Start a project
            </Button>
          </div>
        )}
      </Container>
    </Section>
  );
}
