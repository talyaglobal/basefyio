import type { Metadata } from "next";
import { padVersion } from "@/lib/version-format";
import { LocaleLink } from "@/ui/locale-link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { Breadcrumb } from "@/ui/breadcrumb";
import { DocLine } from "@/ui/doc-line";
import { Prose } from "@/ui/prose";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { RSS_ALTERNATE } from "@/lib/seo/metadata";
import { docsPath, docsUrl } from "@/lib/public-hosts";
import { getAppPortalUrl } from "@/lib/site-url";
import { getChangelog, latestRelease } from "@/lib/platform-data";
import { docsPageIn } from "@/lib/docs/source";
import { docsMarkdownHref, docsNeighbours, docsPageBySlug, DOCS_PAGES, treeKey, type DocsPage } from "@/lib/docs/tree";
import { renderDoc } from "@/lib/docs/render";
import { GITHUB_URL } from "@/components/site/nav";
import { MarketingFeedback } from "@/components/marketing-feedback";
import { CopyMarkdownButton } from "@/components/docs/copy-markdown-button";
import { DocShot } from "@/components/docs/doc-shot";
import { DocsTocDisclosure, DocsTocRail } from "@/components/docs/docs-toc";

type Params = { slug?: string[] };

export const dynamicParams = false;

export function generateStaticParams(): Params[] {
  return DOCS_PAGES.map((p) => ({ slug: p.slug === "index" ? [] : [p.slug] }));
}

function pageFor(slug: string[] | undefined) {
  if (!slug || slug.length === 0) return docsPageBySlug("index");
  if (slug.length !== 1 || slug[0] === "index") return undefined;
  return docsPageBySlug(slug[0]);
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const english = pageFor((await params).slug);
  if (!english) return {};
  const [{ contentLocale }, t] = await Promise.all([getSiteLocale(), getHeadTranslations("docs.meta")]);
  const page = docsPageIn(english, contentLocale);
  return withAbsoluteSiteUrls(page.href, {
    title: page.title,
    description: page.description,
    // The Markdown twin, for readers that are programs (llmstxt.org).
    alternates: { types: { ...RSS_ALTERNATE, "text/markdown": docsUrl(docsMarkdownHref(page.slug)) } },
    openGraph: {
      title: t("title", { page: page.title }),
      description: page.description,
    },
  });
}

/** Version for the document line: the newest changelog entry, else this build's release number. */
async function docsVersion(): Promise<{ value: string; href: string } | undefined> {
  const changelog = `${getAppPortalUrl()}/changelog`;
  const release = latestRelease(await getChangelog());
  const value = padVersion(release?.version ?? process.env.NEXT_PUBLIC_RELEASE_VERSION ?? "");
  if (!value) return undefined;
  return { value, href: release ? `${changelog}/${release.slug}` : changelog };
}

export default async function DocsPage({ params }: { params: Promise<Params> }) {
  const slug = pageFor((await params).slug)?.slug;
  if (!slug) notFound();
  const { locale } = await getSiteLocale();
  // The page and its neighbours each in the language they have; `language` marks the English ones.
  const inLocale = (p: DocsPage | undefined) => p && docsPageIn(p, locale);
  const page = inLocale(docsPageBySlug(slug))!;
  const [language, t, pages] = await Promise.all([recordLanguage(), getTranslations("docs"), getTranslations("shell.nav.items")]);
  const body = language(page.href);
  const group = (p: DocsPage) => t(`tree.groups.${treeKey(p.group)}` as Parameters<typeof t>[0]);

  const [{ lead, content, toc }, version] = await Promise.all([renderDoc(slug, locale), docsVersion()]);
  const neighbours = docsNeighbours(slug);
  const previous = inLocale(neighbours.previous);
  const next = inLocale(neighbours.next);
  const markdownHref = docsPath(docsMarkdownHref(page.slug));
  const editHref = `${GITHUB_URL}/edit/main/apps/website/content/docs/${page.slug}.mdx`;

  return (
    <div className="flex gap-10 py-8">
      <article className="min-w-0 max-w-[45rem] flex-1">
        <Breadcrumb
          className="print:hidden"
          items={[
            { label: pages("docs.label"), href: docsPath("/docs") },
            { label: group(page) },
            { label: page.nav, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mt-4" />
        <h1 className="mt-4 text-doc-h1 text-foreground" {...body}>{page.heading}</h1>
        {/* The page's own opening paragraph is its one-line definition; the meta description stays for search and llms.txt. */}
        <div className="mt-3 text-prose-lg text-muted-foreground [&_a]:text-link [&_a]:underline [&_a]:decoration-1 [&_a]:underline-offset-[3px] [&_code]:rounded-[4px] [&_code]:bg-muted [&_code]:px-[0.3em] [&_strong]:font-medium [&_strong]:text-foreground" {...body}>
          {lead ?? <p>{page.description}</p>}
        </div>
        {/* Only what changes a reader's decision stays under the title; version, date and the edit link are in the footer. */}
        {page.appliesTo !== "Hosted and self-hosted" || page.since ? (
          <DocLine
            className="mt-4"
            appliesTo={page.appliesTo !== "Hosted and self-hosted" ? page.appliesTo : undefined}
            since={page.since}
          />
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden">
          <CopyMarkdownButton
            href={markdownHref}
            text={{
              copy: t("copyMarkdown.copy"),
              copied: t("copyMarkdown.copied"),
              failed: t("copyMarkdown.failed"),
              copiedStatus: t("copyMarkdown.copiedStatus"),
              failedStatus: t("copyMarkdown.failedStatus"),
            }}
          />
        </div>

        {toc.length > 1 ? <DocsTocDisclosure entries={toc} title={t("toc.title")} language={body} /> : null}

        <DocShot slug={slug} className="mt-8" />

        <Prose className="mt-10 !max-w-none border-t border-border pt-8" {...body}>{content}</Prose>

        <footer className="mt-16 border-t border-border pt-6 print:hidden">
          <p className="text-body text-muted-foreground">
            {t.rich("page.helpful", {
              feedback: () => (
                <MarketingFeedback appUrl={getAppPortalUrl()} className="text-link underline decoration-1 underline-offset-[3px] hover:decoration-2" />
              ),
            })}
          </p>
          <DocLine className="mt-3" updated={page.updated} version={version} editHref={editHref} />
          <nav aria-label={t("page.pager")} className="mt-8 grid gap-4 sm:grid-cols-2">
            {previous ? (
              <LocaleLink href={docsPath(previous.href)} className="group flex flex-col rounded-[8px] border border-border px-4 py-3 transition-colors duration-fast hover:border-border-strong">
                <span className="text-body-sm text-muted-foreground">{t("page.previous", { group: group(previous) })}</span>
                <span className="text-body font-medium text-foreground group-hover:text-link" {...language(previous.href)}>{previous.nav}</span>
              </LocaleLink>
            ) : (
              <span />
            )}
            {next ? (
              <LocaleLink href={docsPath(next.href)} className="group flex flex-col items-end rounded-[8px] border border-border px-4 py-3 text-right transition-colors duration-fast hover:border-border-strong">
                <span className="text-body-sm text-muted-foreground">{t("page.next", { group: group(next) })}</span>
                <span className="text-body font-medium text-foreground group-hover:text-link" {...language(next.href)}>{next.nav}</span>
              </LocaleLink>
            ) : null}
          </nav>
        </footer>
      </article>

      {toc.length > 1 ? <DocsTocRail entries={toc} title={t("toc.title")} language={body} /> : null}
    </div>
  );
}
