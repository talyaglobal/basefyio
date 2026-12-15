import { PlanTable } from "@/components/pricing/plan-table";
import { CONTACT_EMAIL } from "@/components/site/nav";
import type { PlansReading } from "@/lib/platform-data";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";

/** The education discount as the billing code grants it (student.discount). */
export const EDUCATION_LINE = "Education discount: 90% off a paid plan's monthly price once you verify an academic e-mail address.";

/**
 * Block 4: the live plan table, the scope of the limits, Enterprise, the education discount and
 * the way to /pricing. With no answer from the plans endpoint the block is one sentence.
 */
export function HomePricing({ reading }: { reading: PlansReading | null }) {
  return (
    <Section id="pricing">
      <Container className="flex flex-col gap-6">
        <Heading level={2} size="site-h2">
          Pricing
        </Heading>
        {reading ? (
          <>
            <div className="max-w-3xl">
              <PlanTable reading={reading} />
            </div>
            <ul className="flex max-w-3xl flex-col gap-2 text-prose text-foreground">
              <li>Limits apply to the whole organization, not to each project.</li>
              <li>
                Enterprise: limits arranged with us. Write to{" "}
                <Link href={`mailto:${CONTACT_EMAIL}?subject=basefyio%20Enterprise`}>{CONTACT_EMAIL}</Link>.
              </li>
              <li>{EDUCATION_LINE}</li>
            </ul>
            <p className="text-prose">
              <Link href="/pricing">Compare plans in detail</Link>
            </p>
          </>
        ) : (
          <p className="text-prose text-foreground">
            Plans are not available right now. See <Link href="/pricing">/pricing</Link>.
          </p>
        )}
      </Container>
    </Section>
  );
}
