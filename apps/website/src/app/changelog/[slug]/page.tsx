import type { Metadata } from "next";
import { padVersion } from "@/lib/version-format";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { PostingMarkdown } from "@/components/careers/markdown";
import { KIND_LABEL, KIND_TONE } from "@/components/changelog/kind";
import { getChangelog, getChangelogEntry } from "@/lib/platform-data";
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
  const entry = await getChangelogEntry(slug);
  if (!entry) return { title: "Release not found", robots: { index: false, follow: false } };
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
  const [entry, reading, siteUrl] = await Promise.all([getChangelogEntry(slug), getChangelog(), getSiteUrlFromRequest()]);
  if (!entry) notFound();
  const body = await bodyLanguage(`/changelog/${entry.slug}`);
  const base = siteUrl.replace(/\/$/, "");
  const entries = reading?.entries ?? [];
  const i = entries.findIndex((e) => e.slug === entry.slug);
  const newer = i > 0 ? entries[i - 1] : null;
  const older = i >= 0 ? (entries[i + 1] ?? null) : null;

  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Changelog", url: `${base}/changelog` },
            { name: entry.title, url: `${base}/changelog/${entry.slug}` },
          ]}
        />
        <article {...body} className="max-w-[45rem]">
          <header className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
              {entry.version ? <Badge tone="brand">v{padVersion(entry.version)}</Badge> : null}
              {entry.kind ? <Badge tone={KIND_TONE[entry.kind]}>{KIND_LABEL[entry.kind]}</Badge> : null}
              <time dateTime={entry.date}>{formatDate(entry.date)}</time>
            </div>
            <Heading level={1} size="site-h1" className="text-balance">
              {entry.title}
            </Heading>
            {entry.summary ? <Lead>{entry.summary}</Lead> : null}
          </header>
          <div className="mt-10 border-t border-border pt-8">
            <PostingMarkdown source={entry.body} sectionHeadings />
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
