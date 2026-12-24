import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { padVersion } from "@/lib/version-format";
import { notFound } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs, sectionTrail } from "@/components/seo/breadcrumbs";
import { PostingMarkdown } from "@/components/careers/markdown";
import { KIND_TONE, kindLabels } from "@/components/changelog/kind";
import { getChangelog, getRelease, releaseLanguage, type ChangelogEntry } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { fillParts } from "@/lib/fill-text";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Badge } from "@/ui/badge";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { RecordText } from "@/ui/record-text";

type Params = { slug: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const release = await getRelease(slug, (await getSiteLocale()).contentLocale);
  if (release.state === "missing") {
    const t = await getTranslations("content.changelog.meta");
    return { title: t("releaseNotFound"), robots: { index: false, follow: false } };
  }
  const entry = release.state === "found" ? release.entry : release.listed;
  const t = await getHeadTranslations("content.changelog.meta");
  if (!entry) return buildMetadata({ path: `/changelog/${slug}`, title: t("releaseNotes"), description: t("aRelease") });
  return buildMetadata({
    path: `/changelog/${entry.slug}`,
    title: entry.version ? `${entry.title} (v${padVersion(entry.version)})` : entry.title,
    description: entry.summary || t("releaseDescription", { title: entry.title }),
  });
}

export default async function ReleasePage({ params }: { params: Promise<Params> }) {
  const [{ slug }, locale] = await Promise.all([params, getLocale()]);
  const [release, reading, siteUrl] = await Promise.all([getRelease(slug, locale), getChangelog(locale), getSiteUrlFromRequest()]);
  if (release.state === "missing") notFound();
  const entry = release.state === "found" ? release.entry : release.listed;
  // What the dashboard sent decides, not the list of translations: the two are deployed one after the other.
  const body = entry ? releaseLanguage(entry, locale) : {};
  const base = siteUrl.replace(/\/$/, "");
  const entries = reading?.entries ?? [];
  const i = entries.findIndex((e) => e.slug === slug);
  const newer = i > 0 ? entries[i - 1] : null;
  const older = i >= 0 ? (entries[i + 1] ?? null) : null;
  const [t, trail] = await Promise.all([
    getTranslations("content.changelog"),
    sectionTrail(base, "changelog"),
  ]);
  const kinds = kindLabels(await getTranslations("content.changelog.kind"));

  // The stand-in title is in the reader's language already.
  const title = entry?.title ?? t("meta.releaseNotes");
  /** Another release's title inside a sentence of the site. */
  const other = (key: "older" | "newer", e: ChangelogEntry) => (
    <Link href={`/changelog/${e.slug}`}>
      {fillParts<ReactNode>(t(key, { title: "{title}" }), { title: <RecordText language={releaseLanguage(e, locale)}>{e.title}</RecordText> }).map((part, i) => <Fragment key={i}>{part}</Fragment>)}
    </Link>
  );

  return (
    <SiteShell>
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            ...trail,
            { name: title, url: `${base}/changelog/${slug}`, language: body },
          ]}
        />
        {body.lang ? <EnglishOnlyNotice className="mb-6" always /> : null}
        <article className="max-w-[45rem]">
          <header className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
              {entry?.version ? <Badge tone="brand">v{padVersion(entry.version)}</Badge> : null}
              {entry?.kind ? <Badge tone={KIND_TONE[entry.kind]}>{kinds[entry.kind]}</Badge> : null}
              {entry ? <time dateTime={entry.date}>{formatDate(entry.date, locale)}</time> : null}
            </div>
            <Heading level={1} size="site-h1" className="text-balance" {...body}>
              {title}
            </Heading>
            {entry?.summary ? <Lead {...body}>{entry.summary}</Lead> : null}
          </header>
          <div className="mt-10 border-t border-border pt-8" {...(release.state === "found" ? body : {})}>
            {release.state === "found" ? (
              <PostingMarkdown source={release.entry.body} sectionHeadings />
            ) : (
              <p className="text-prose text-muted-foreground">{t("notesUnavailable")}</p>
            )}
          </div>
          <nav aria-label={t("otherReleases")} className="mt-12 grid gap-4 border-t border-border pt-6 text-body sm:grid-cols-2">
            <div>{older ? other("older", older) : null}</div>
            <div className="sm:text-right">{newer ? other("newer", newer) : null}</div>
          </nav>
          <p className="mt-6 text-body text-muted-foreground">
            <Link href="/changelog">{t("all")}</Link>
          </p>
        </article>
      </Container>
    </SiteShell>
  );
}
