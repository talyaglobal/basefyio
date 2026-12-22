import type { Metadata } from "next";
import { padVersion } from "@/lib/version-format";
import { LocaleLink } from "@/ui/locale-link";
import { notFound } from "next/navigation";
import { Breadcrumb } from "@/ui/breadcrumb";
import { DocLine } from "@/ui/doc-line";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { docsPath, docsUrl } from "@/lib/public-hosts";
import { getAppPortalUrl } from "@/lib/site-url";
import { getChangelog, latestRelease } from "@/lib/platform-data";
import { docsMarkdownHref, docsNeighbours, docsPageBySlug, DOCS_PAGES } from "@/lib/docs/tree";
import { renderDoc } from "@/lib/docs/render";
import { GITHUB_URL } from "@/components/site/nav";
import { MarketingFeedback } from "@/components/marketing-feedback";
import { CopyMarkdownButton } from "@/components/docs/copy-markdown-button";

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
  const page = pageFor((await params).slug);
  if (!page) return {};
  return withAbsoluteSiteUrls(page.href, {
    title: page.title,
    description: page.description,
    openGraph: {
      title: `${page.title} | basefyio Docs`,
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
  const page = pageFor((await params).slug);
  if (!page) notFound();
  const body = await bodyLanguage(page.href);

  const [{ lead, content, toc }, version] = await Promise.all([renderDoc(page.slug), docsVersion()]);
  const { previous, next } = docsNeighbours(page.slug);
  const markdownHref = docsPath(docsMarkdownHref(page.slug));
  const editHref = `${GITHUB_URL}/edit/main/apps/website/content/docs/${page.slug}.mdx`;

  return (
    <div className="flex gap-10 py-8">
      <article {...body} className="min-w-0 max-w-[45rem] flex-1">
        <Breadcrumb
          className="print:hidden"
          items={[
            { label: "Docs", href: docsPath("/docs") },
            { label: page.group },
            { label: page.nav },
          ]}
        />
        <h1 className="mt-4 text-doc-h1 text-foreground">{page.heading}</h1>
        {/* The page's own opening paragraph is its one-line definition; the meta description stays for search and llms.txt. */}
        <div className="mt-3 text-prose-lg text-muted-foreground [&_a]:text-link [&_a]:underline [&_a]:decoration-1 [&_a]:underline-offset-[3px] [&_code]:rounded-[4px] [&_code]:bg-muted [&_code]:px-[0.3em] [&_strong]:font-medium [&_strong]:text-foreground">
          {lead ?? <p>{page.description}</p>}
        </div>
        <DocLine
          className="mt-4"
          version={version}
          updated={page.updated}
          licence={{ label: "AGPL-3.0 server, MIT clients", href: `${GITHUB_URL}/blob/main/COPYRIGHT.md` }}
          appliesTo={page.appliesTo}
          since={page.since}
          markdownHref={docsUrl(docsMarkdownHref(page.slug))}
        />
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden">
          <CopyMarkdownButton href={markdownHref} />
          <Link href={editHref} className="text-body-sm">
            Edit on GitHub
          </Link>
        </div>

        <Prose className="mt-10 !max-w-none border-t border-border pt-8">{content}</Prose>

        <footer className="mt-16 border-t border-border pt-6 print:hidden">
          <p className="text-body text-muted-foreground">
            Was this page helpful? Tell us what was missing or wrong:{" "}
            <MarketingFeedback appUrl={getAppPortalUrl()} className="text-link underline decoration-1 underline-offset-[3px] hover:decoration-2" />
            {" "}or <Link href={editHref}>edit this page on GitHub</Link>.
          </p>
          <nav aria-label="Previous and next page" className="mt-8 grid gap-4 sm:grid-cols-2">
            {previous ? (
              <LocaleLink href={docsPath(previous.href)} className="group flex flex-col rounded-[8px] border border-border px-4 py-3 transition-colors duration-fast hover:border-border-strong">
                <span className="text-body-sm text-muted-foreground">Previous</span>
                <span className="text-body font-medium text-foreground group-hover:text-link">{previous.nav}</span>
              </LocaleLink>
            ) : (
              <span />
            )}
            {next ? (
              <LocaleLink href={docsPath(next.href)} className="group flex flex-col items-end rounded-[8px] border border-border px-4 py-3 text-right transition-colors duration-fast hover:border-border-strong">
                <span className="text-body-sm text-muted-foreground">Next</span>
                <span className="text-body font-medium text-foreground group-hover:text-link">{next.nav}</span>
              </LocaleLink>
            ) : null}
          </nav>
        </footer>
      </article>

      {toc.length > 1 ? (
        <aside aria-labelledby="on-this-page" className="sticky top-[8rem] hidden max-h-[calc(100vh-9rem)] w-[200px] shrink-0 self-start overflow-y-auto xl:block print:hidden">
          <p id="on-this-page" className="text-body-sm font-medium text-foreground">
            On this page
          </p>
          <ul className="mt-2 flex flex-col gap-1.5 border-l border-border">
            {toc.map((entry) => (
              <li key={entry.id}>
                <a
                  href={`#${entry.id}`}
                  className={`-ml-px block border-l border-transparent text-body-sm text-muted-foreground transition-colors duration-fast hover:border-border-strong hover:text-foreground ${entry.depth === 3 ? "pl-6" : "pl-3"}`}
                >
                  {entry.title}
                </a>
              </li>
            ))}
          </ul>
        </aside>
      ) : null}
    </div>
  );
}
