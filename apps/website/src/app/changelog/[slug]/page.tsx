import type { Metadata } from "next";
import { padVersion } from "@/lib/version-format";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { PostingMarkdown } from "@/components/careers/markdown";
import { KIND_LABEL, KIND_TONE } from "@/components/changelog/kind";
import { getChangelog, getRelease } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Badge } from "@/ui/badge";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";

type Params = { slug: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const release = await getRelease(slug);
  if (release.state === "missing") return { title: "Release not found", robots: { index: false, follow: false } };
  const entry = release.state === "found" ? release.entry : release.listed;
  if (!entry) return buildMetadata({ path: `/changelog/${slug}`, title: "Release notes", description: "A basefyio release." });
  return buildMetadata({
    path: `/changelog/${entry.slug}`,
    title: entry.version ? `${entry.title} (v${padVersion(entry.version)})` : entry.title,
    description: entry.summary || `${entry.title}, a basefyio release.`,
  });
}

function formatDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export default async function ReleasePage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const [release, reading, siteUrl] = await Promise.all([getRelease(slug), getChangelog(), getSiteUrlFromRequest()]);
  if (release.state === "missing") notFound();
  const entry = release.state === "found" ? release.entry : release.listed;
  const body = await bodyLanguage(`/changelog/${slug}`);
  const base = siteUrl.replace(/\/$/, "");
  const entries = reading?.entries ?? [];
  const i = entries.findIndex((e) => e.slug === slug);
  const newer = i > 0 ? entries[i - 1] : null;
  const older = i >= 0 ? (entries[i + 1] ?? null) : null;

  const title = entry?.title ?? "Release notes";

  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Changelog", url: `${base}/changelog` },
            { name: title, url: `${base}/changelog/${slug}` },
          ]}
        />
        <article {...body} className="max-w-[45rem]">
          <header className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
              {entry?.version ? <Badge tone="brand">v{padVersion(entry.version)}</Badge> : null}
              {entry?.kind ? <Badge tone={KIND_TONE[entry.kind]}>{KIND_LABEL[entry.kind]}</Badge> : null}
              {entry ? <time dateTime={entry.date}>{formatDate(entry.date)}</time> : null}
            </div>
            <Heading level={1} size="site-h1" className="text-balance">
              {title}
            </Heading>
            {entry?.summary ? <Lead>{entry.summary}</Lead> : null}
          </header>
          <div className="mt-10 border-t border-border pt-8">
            {release.state === "found" ? (
              <PostingMarkdown source={release.entry.body} sectionHeadings />
            ) : (
              <p className="text-prose text-muted-foreground">The notes of this release could not be read just now. Try again in a minute.</p>
            )}
          </div>
          <nav aria-label="Other releases" className="mt-12 grid gap-4 border-t border-border pt-6 text-body sm:grid-cols-2">
            <div>{older ? <Link href={`/changelog/${older.slug}`}>Older: {older.title}</Link> : null}</div>
            <div className="sm:text-right">{newer ? <Link href={`/changelog/${newer.slug}`}>Newer: {newer.title}</Link> : null}</div>
          </nav>
          <p className="mt-6 text-body text-muted-foreground">
            <Link href="/changelog">All releases</Link>
          </p>
        </article>
      </Container>
    </SiteShell>
  );
}
