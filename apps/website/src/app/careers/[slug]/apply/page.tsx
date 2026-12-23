import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { ClientMessages } from "@/components/i18n/client-messages";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { getHeadTranslations } from "@/i18n/head-translations";
import { inSentence, metaLine } from "@/components/careers/api-text";
import { ApplyForm } from "@/components/careers/apply-form";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { getOpenPostings, getPosting } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { getPublicApiUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";

type Params = { slug: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const posting = await getPosting(slug);
  if (!posting) {
    const t = await getTranslations("careers.meta");
    return { title: t("notFoundTitle"), robots: { index: false, follow: false } };
  }
  const t = await getHeadTranslations("careers.meta");
  return buildMetadata({
    path: `/careers/${posting.slug}/apply`,
    title: t("applyTitle", { title: posting.title }),
    description: t("applyDescription", { title: posting.title }),
    noindex: true,
  });
}

export default async function ApplyPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const [posting, listing] = await Promise.all([getPosting(slug), getOpenPostings()]);
  if (!posting) notFound();

  // Only what the API delivers is in English for certain; the frame around it follows the page.
  const apiText = await bodyLanguage(`/careers/${posting.slug}/apply`);

  const [t, labels] = await Promise.all([getTranslations("careers.closed"), getTranslations("careers.labels")]);

  // Applications switched off: say so instead of showing a form that cannot be sent.
  if (listing && !listing.accepting) {
    return (
      <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
        <Container className="flex max-w-[40rem] flex-col items-start gap-4 py-16 md:py-24">
          <EnglishOnlyNotice />
          <Heading level={1} size="site-h2">
            {t("title")}
          </Heading>
          <p className="text-prose text-muted-foreground">
            {inSentence((title) => t("body", { title }), posting.title, apiText)}
          </p>
          <Button href="/careers" variant="secondary" size="lg">
            {t("back")}
          </Button>
        </Container>
      </SiteShell>
    );
  }

  return (
    <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
      <ClientMessages paths={["ui.breadcrumb", "ui.copy", "ui.countedTextarea", "ui.errorSummary", "ui.field", "ui.fileDrop", "ui.input", "careers.apply"]}>
        <ApplyForm
          apiText={apiText}
          notice={<EnglishOnlyNotice className="mb-6" />}
          slug={posting.slug}
          title={posting.title}
          meta={metaLine(posting, labels, apiText)}
          openApplication={!!posting.openApplication}
          apiUrl={getPublicApiUrl()}
          contactEmail={CONTACT_EMAIL}
          roleHref={`/careers/${posting.slug}`}
        />
      </ClientMessages>
    </SiteShell>
  );
}
