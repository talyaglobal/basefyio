import { faqSchema } from "@basefyio/geo";
import { JsonLd } from "@/components/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { createGeoProfile } from "@/lib/geo/profile";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Section } from "@/ui/section";

/**
 * The questions and answers of the GEO profile as a plain list, and the same list as FAQPage
 * JSON-LD. Visible text and schema share one source, so they cannot drift apart. Every answer
 * stands alone: an answer engine may quote one of them with no context.
 */
export async function HomeFaq() {
  const siteUrl = await getSiteUrlFromRequest();
  const profile = createGeoProfile(siteUrl);
  const faqs = profile.faqs ?? [];
  if (faqs.length === 0) return null;

  return (
    <Section id="faq">
      <Container className="flex flex-col gap-6">
        <Heading level={2} size="site-h2">
          Questions
        </Heading>
        <div className="flex max-w-3xl flex-col border-t-[1.5px] border-foreground">
          {faqs.map((faq) => (
            <div key={faq.question} className="border-b border-border py-5">
              <h3 className="text-doc-h3 font-semibold text-foreground">{faq.question}</h3>
              <p className="mt-2 text-prose text-foreground">{faq.answer}</p>
            </div>
          ))}
        </div>
      </Container>
      <JsonLd data={faqSchema(profile) as Record<string, unknown>} />
    </Section>
  );
}
