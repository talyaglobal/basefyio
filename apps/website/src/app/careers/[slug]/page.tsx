import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { PostingMarkdown } from "@/components/careers/markdown";
import { ApplyBar, PostingSidebar } from "@/components/careers/posting-sidebar";
import { locationLine, metaParts, noAngles, plainText } from "@/components/careers/posting";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { getOpenPostings, getPosting } from "@/lib/platform-data";
import { jobPostingSchema } from "@/lib/seo/json-ld";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";

type Params = { slug: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const posting = await getPosting(slug);
  const t = await getTranslations("careers.meta");
  if (!posting) return { title: t("notFoundTitle"), robots: { index: false, follow: false } };
  return buildMetadata({
    path: `/careers/${posting.slug}`,
    title: posting.title,
    description: posting.summary || t("postingDescription", { title: posting.title }),
  });
}

/** What happens to an application, in order; the words are `careers.posting.steps`. */
const HIRING_STEPS = ["read", "talk", "sample", "answer"] as const;

export default async function PostingPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const [posting, listing, siteUrl] = await Promise.all([getPosting(slug), getOpenPostings(), getSiteUrlFromRequest()]);
  if (!posting) notFound();
  const base = siteUrl.replace(/\/$/, "");
  const url = `${base}/careers/${posting.slug}`;
  const accepting = listing?.accepting ?? true;
  const applyHref = `/careers/${posting.slug}/apply`;
  const remote = posting.workMode === "REMOTE";
  const [t, labels] = await Promise.all([getTranslations("careers"), getTranslations("careers.labels")]);

  const sections: Array<{ id: string; title: string; body: string | null | undefined }> = [
    { id: "about", title: t("posting.sections.about"), body: posting.about },
    { id: "do", title: t("posting.sections.do"), body: posting.responsibilities },
    { id: "look-for", title: t("posting.sections.lookFor"), body: posting.requirements },
    { id: "nice", title: t("posting.sections.nice"), body: posting.niceToHave },
    { id: "offer", title: t("posting.sections.offer"), body: posting.offer },
  ];
  const shown = sections.filter((s) => s.body && s.body.trim());

  // JobPosting needs a place or remote work; the open application is not a job.
  const jsonLd =
    !posting.openApplication && (posting.location || remote)
      ? jobPostingSchema({
          url,
          title: posting.title,
          description: plainText(
            [posting.summary, posting.about, posting.responsibilities, posting.requirements, posting.niceToHave, posting.offer]
              .filter(Boolean)
              .join("\n\n"),
          ),
          datePosted: posting.publishedAt,
          validThrough: posting.closesAt,
          employmentType: posting.employmentType,
          location: posting.location,
          remote,
          siteUrl: base,
        })
      : null;

  const body = await bodyLanguage(`/careers/${posting.slug}`);

  return (
    <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
      {jsonLd ? <JsonLd data={jsonLd} /> : null}
      <Container {...body} className="pb-28 pt-10 md:pt-14 lg:pb-16">
        <Breadcrumbs
          items={[
            { name: t("common.breadcrumbHome"), url: `${base}/` },
            { name: t("meta.title"), url: `${base}/careers` },
            { name: noAngles(posting.title), url },
          ]}
        />
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-16">
          <article className="min-w-0">
            <header className="flex flex-col gap-4">
              <Heading level={1} size="site-h1">
                {posting.title}
              </Heading>
              <p className="text-prose text-muted-foreground">{metaParts(posting, labels).join(" · ") || locationLine(posting, labels)}</p>
              {posting.summary ? <Lead>{posting.summary}</Lead> : null}
            </header>

            <div className="mt-10 flex flex-col gap-10">
              {shown.map((s) => (
                <section key={s.id} aria-labelledby={`sec-${s.id}`} className="border-t border-border pt-8">
                  <Heading level={2} size="doc-h2" id={`sec-${s.id}`} className="mb-4">
                    {s.title}
                  </Heading>
                  <PostingMarkdown source={s.body as string} />
                </section>
              ))}
              <section aria-labelledby="sec-hire" className="border-t border-border pt-8">
                <Heading level={2} size="doc-h2" id="sec-hire" className="mb-4">
                  {t("common.howWeHire")}
                </Heading>
                <ol className="flex max-w-[45rem] list-decimal flex-col gap-2 pl-5 text-prose text-muted-foreground marker:text-faint">
                  {HIRING_STEPS.map((step) => (
                    <li key={step}>{t(`posting.steps.${step}`)}</li>
                  ))}
                </ol>
                <p className="mt-4 text-body text-muted-foreground">
                  {t.rich("posting.more", {
                    hire: (words) => <Link href="/careers#how-we-hire">{words}</Link>,
                    privacy: (words) => <Link href="/careers/privacy">{words}</Link>,
                  })}
                </p>
              </section>
            </div>
          </article>

          <aside aria-label={t("posting.aside")} className="lg:sticky lg:top-24 lg:self-start">
            <PostingSidebar posting={posting} accepting={accepting} applyHref={applyHref} />
          </aside>
        </div>
      </Container>
      <ApplyBar {...body} title={posting.title} accepting={accepting} applyHref={applyHref} />
    </SiteShell>
  );
}
