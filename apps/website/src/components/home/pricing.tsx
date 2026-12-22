import { ArrowRight } from "lucide-react";
import { EducationLine } from "@/components/pricing/plan-basics";
import { PlanCards } from "@/components/pricing/plan-cards";
import type { LaunchView } from "@/lib/launch-pricing-core";
import type { PlansReading } from "@/lib/platform-data";
import { getPublicApiUrl, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { SourceLine } from "@/ui/source-line";

/**
 * Block 6: the plan cards of /pricing (Enterprise included), the way to the full comparison and
 * the education discount. With no answer from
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
            <PlanCards plans={reading.plans} launch={launch} />
            <div className="flex flex-col gap-3 border-t border-border pt-6 text-body text-muted-foreground lg:flex-row lg:justify-between lg:gap-8">
              <EducationLine />
              <SourceLine
                className="lg:text-right"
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
