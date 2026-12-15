import { GraduationCap, Mail, Users } from "lucide-react";
import { PlanNotes } from "@/components/pricing/plan-notes";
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
    <Section id="pricing" tone="tint" spacing="spacious">
      <Container className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <span aria-hidden="true" className="block h-1 w-10 rounded-[2px] bg-gold" />
          <Heading level={2} size="site-h2">
            Pricing
          </Heading>
        </div>
        {reading ? (
          <>
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-center lg:gap-12">
              <div className="min-w-0 rounded-[8px] border border-brand-border bg-background p-4 sm:p-6 lg:col-span-8">
                <PlanTable reading={reading} />
              </div>
              <div className="lg:col-span-4">
                <PlanNotes
                  items={[
                    { icon: Users, text: "Limits apply to the whole organization, not to each project." },
                    {
                      icon: Mail,
                      text: (
                        <>
                          Enterprise: limits arranged with us. Write to{" "}
                          <Link href={`mailto:${CONTACT_EMAIL}?subject=basefyio%20Enterprise`}>{CONTACT_EMAIL}</Link>.
                        </>
                      ),
                    },
                    { icon: GraduationCap, tone: "gold", text: EDUCATION_LINE },
                  ]}
                />
              </div>
            </div>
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
