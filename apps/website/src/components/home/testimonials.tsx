import { useTranslations } from "next-intl";
import { Container } from "@/ui/container";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";

export interface Testimonial {
  /** The person's own words, as they wrote them (shortened only with their approval). */
  quote: string;
  name: string;
  /** Role and company, as the person wants them shown. */
  role?: string;
  /** ISO date the person agreed to be quoted here with their name. */
  approvedOn: string;
}

/**
 * What customers said, in their own words. Only real messages whose author agreed to be quoted go
 * in this list; nothing is written on anyone's behalf. While it is empty the block is not rendered.
 */
const TESTIMONIALS: Testimonial[] = [];

export function Testimonials() {
  const translate = useTranslations("home.testimonials");
  if (TESTIMONIALS.length === 0) return null;
  return (
    <Section spacing="spacious" aria-labelledby="testimonials-title" data-home-section="testimonials">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading id="testimonials-title" title={translate("title")} />
        <ul className="grid grid-cols-1 gap-8 md:grid-cols-2 md:gap-10">
          {TESTIMONIALS.map((t) => (
            <li key={t.name}>
              <figure className="m-0 flex h-full flex-col gap-4 border-t border-border-strong pt-5">
                <blockquote className="m-0 text-pretty text-prose-lg text-foreground">“{t.quote}”</blockquote>
                <figcaption className="mt-auto text-body text-muted-foreground">
                  <span className="font-medium text-foreground">{t.name}</span>
                  {t.role ? `, ${t.role}` : null}
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      </Container>
    </Section>
  );
}
