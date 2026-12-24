import { faqSchema } from "@basefyio/geo";
import { getLocale, getTranslations } from "next-intl/server";
import { JsonLd } from "@/components/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { createGeoProfile } from "@/lib/geo/profile";
import { Accordion } from "@/ui/accordion";
import { Container } from "@/ui/container";
import { Section } from "@/ui/section";

/**
 * The questions and answers of the GEO profile in an accordion (native details: every answer stays
 * in the DOM when closed), and the same list as FAQPage JSON-LD. Visible text and schema share one
 * source, so they cannot drift apart. Every answer stands alone: an answer engine may quote one of
 * them with no context.
 */
export async function HomeFaq() {
  const siteUrl = await getSiteUrlFromRequest();
  const t = await getTranslations("home");
  const profile = createGeoProfile(siteUrl, t, await getLocale());
  const faqs = profile.faqs ?? [];
  if (faqs.length === 0) return null;

  return (
    <Section id="faq" spacing="default" aria-labelledby="faq-title" data-home-section="faq">
      <Container className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-10">
        <div className="lg:col-span-4">
          <h2
            id="faq-title"
            className="text-balance text-site-h2 font-semibold text-foreground md:text-site-h2-lg lg:sticky lg:top-24"
          >
            {t("faq.title")}
          </h2>
        </div>
        <Accordion
          className="lg:col-span-8"
          headingLevel={3}
          items={faqs.map((faq, i) => ({
            id: `faq-${i + 1}`,
            title: faq.question,
            content: <p>{faq.answer}</p>,
          }))}
        />
      </Container>
      <JsonLd data={faqSchema(profile) as Record<string, unknown>} />
    </Section>
  );
}
