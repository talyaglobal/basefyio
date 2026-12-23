import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { ClientMessages } from "@/components/i18n/client-messages";
import { ApplyForm } from "@/components/careers/apply-form";
import { metaParts } from "@/components/careers/posting";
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
  if (!posting) return { title: "Role not found", robots: { index: false, follow: false } };
  return buildMetadata({
    path: `/careers/${posting.slug}/apply`,
    title: `Apply: ${posting.title}`,
    description: `Apply for ${posting.title} at basefyio.`,
    noindex: true,
  });
}

export default async function ApplyPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const [posting, listing] = await Promise.all([getPosting(slug), getOpenPostings()]);
  if (!posting) notFound();

  const body = await bodyLanguage(`/careers/${posting.slug}/apply`);

  // Applications switched off: say so instead of showing a form that cannot be sent.
  if (listing && !listing.accepting) {
    return (
      <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
        <Container {...body} className="flex max-w-[40rem] flex-col items-start gap-4 py-16 md:py-24">
          <Heading level={1} size="site-h2">
            We are not taking applications right now
          </Heading>
          <p className="text-prose text-muted-foreground">
            Applications for {posting.title} are closed at the moment. Look at the careers page again in a little while.
          </p>
          <Button href="/careers" variant="secondary" size="lg">
            Back to careers
          </Button>
        </Container>
      </SiteShell>
    );
  }

  return (
    <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
      <ClientMessages paths={["ui.breadcrumb", "ui.copy", "ui.countedTextarea", "ui.errorSummary", "ui.field", "ui.fileDrop", "ui.input"]}>
        <ApplyForm
          {...body}
          slug={posting.slug}
          title={posting.title}
          meta={metaParts(posting).join(" · ")}
          openApplication={!!posting.openApplication}
          apiUrl={getPublicApiUrl()}
          contactEmail={CONTACT_EMAIL}
          roleHref={`/careers/${posting.slug}`}
        />
      </ClientMessages>
    </SiteShell>
  );
}
