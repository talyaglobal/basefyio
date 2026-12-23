import type { Metadata } from "next";
import { notFound } from "next/navigation";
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
  if (!posting) return { title: "Role not found", robots: { index: false, follow: false } };
  return buildMetadata({
    path: `/careers/${posting.slug}`,
    title: posting.title,
    description: posting.summary || `${posting.title} at basefyio.`,
  });
}

const HIRING_STEPS = [
  "A person reads your application.",
  "You talk with someone you would work with.",
  "A small, real work sample. We tell you the expected time up front.",
  "We answer either way.",
];

export default async function PostingPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const [posting, listing, siteUrl] = await Promise.all([getPosting(slug), getOpenPostings(), getSiteUrlFromRequest()]);
  if (!posting) notFound();
  const base = siteUrl.replace(/\/$/, "");
  const url = `${base}/careers/${posting.slug}`;
  const accepting = listing?.accepting ?? true;
  const applyHref = `/careers/${posting.slug}/apply`;
  const remote = posting.workMode === "REMOTE";

  const sections: Array<{ id: string; title: string; body: string | null | undefined }> = [
    { id: "about", title: "About the role", body: posting.about },
    { id: "do", title: "What you will do", body: posting.responsibilities },
    { id: "look-for", title: "What we look for", body: posting.requirements },
    { id: "nice", title: "Nice to have", body: posting.niceToHave },
    { id: "offer", title: "What we offer", body: posting.offer },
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
            { name: "Home", url: `${base}/` },
            { name: "Careers", url: `${base}/careers` },
            { name: noAngles(posting.title), url },
          ]}
        />
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-16">
          <article className="min-w-0">
            <header className="flex flex-col gap-4">
              <Heading level={1} size="site-h1">
                {posting.title}
              </Heading>
              <p className="text-prose text-muted-foreground">{metaParts(posting).join(" · ") || locationLine(posting)}</p>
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
                  How we hire
                </Heading>
                <ol className="flex max-w-[45rem] list-decimal flex-col gap-2 pl-5 text-prose text-muted-foreground marker:text-faint">
                  {HIRING_STEPS.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <p className="mt-4 text-body text-muted-foreground">
                  More on <Link href="/careers#how-we-hire">how we hire</Link> and the{" "}
                  <Link href="/careers/privacy">applicant privacy notice</Link>.
                </p>
              </section>
            </div>
          </article>

          <aside aria-label="About this role" className="lg:sticky lg:top-24 lg:self-start">
            <PostingSidebar posting={posting} accepting={accepting} applyHref={applyHref} />
          </aside>
        </div>
      </Container>
      <ApplyBar {...body} title={posting.title} accepting={accepting} applyHref={applyHref} />
    </SiteShell>
  );
}
