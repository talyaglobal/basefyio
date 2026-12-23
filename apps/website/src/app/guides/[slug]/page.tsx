import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import {
  Block,
  FaqList,
  Measure,
  NextStep,
  PageHeader,
  SourceList,
  formatLongDate,
  TableSurface,
} from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { faqSchema, pageArticleSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { docsUrl } from "@/lib/public-hosts";
import { GUIDES, getGuide, getGuideSlugs } from "@/lib/content/guides";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getGuideSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const g = getGuide(params.slug);
  if (!g) return { title: "Not found", robots: { index: false } };
  return buildMetadata({
    path: `/guides/${g.slug}`,
    title: g.title,
    description: g.description,
    type: "article",
    publishedTime: g.updated,
    modifiedTime: g.updated,
  });
}

export default async function GuidePage(props: Params) {
  const params = await props.params;
  const g = getGuide(params.slug);
  if (!g) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/guides/${g.slug}`;

  const body = await bodyLanguage(`/guides/${g.slug}`);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(g.faqs)} />
      <JsonLd
        data={pageArticleSchema({
          url,
          headline: g.title,
          description: g.description,
          datePublished: g.updated,
          dateModified: g.updated,
          siteUrl: base,
        })}
      />
      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Guides", url: `${base}/guides` },
            { name: g.title, url },
          ]}
        />

        <PageHeader
          title={g.title}
          lead={g.answer}
          meta={
            <>
              Last updated:{" "}
              <time dateTime={g.updated}>{formatLongDate(g.updated)}</time>.
              Written by the basefyio team.
            </>
          }
        />

        {g.sections.map((s, index) => (
          <Block key={s.heading} title={s.heading} first={index === 0}>
            {s.paragraphs || s.bullets ? (
              <Measure>
                <Prose size="lg" className="text-muted-foreground">
                  {s.paragraphs?.map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                  {s.bullets ? (
                    <ul>
                      {s.bullets.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  ) : null}
                </Prose>
              </Measure>
            ) : null}
            {s.table ? (
              <div className={s.paragraphs || s.bullets ? "mt-6" : undefined}>
                <TableSurface>
                  <Table
                    caption={s.heading}
                    density="prose"
                    source={{
                      label: g.sources
                        ? "The pages listed under Sources"
                        : "basefyio docs",
                      href: g.sources ? "#sources" : docsUrl(),
                    }}
                    sourceDate={g.updated}
                    sourceDateLabel="Last reviewed"
                  >
                    <THead>
                      <Tr>
                        {s.table.headers.map((h) => (
                          <Th key={h}>{h}</Th>
                        ))}
                      </Tr>
                    </THead>
                    <TBody>
                      {s.table.rows.map((row) => (
                        <Tr key={row[0]}>
                          {row.map((cell, i) =>
                            i === 0 ? (
                              <Th key={i} scope="row">
                                {cell}
                              </Th>
                            ) : (
                              <Td key={i}>{cell}</Td>
                            ),
                          )}
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </TableSurface>
              </div>
            ) : null}
          </Block>
        ))}

        <Block title="Frequently asked questions">
          <FaqList faqs={g.faqs} />
        </Block>

        {g.sources ? (
          <Block title="Sources" id="sources">
            <Measure>
              <SourceList sources={g.sources} />
              <p className="mt-3 text-body-sm text-muted-foreground">
                Details about other products come from their public
                documentation and can change.
              </p>
            </Measure>
          </Block>
        ) : null}

        <Block title="Related">
          <ul className="list-disc space-y-1 pl-6 text-prose text-muted-foreground marker:text-faint">
            {g.related.map(([label, href]) => (
              <li key={href}>
                <Link href={href.startsWith("/docs") ? docsUrl(href) : href}>
                  {label}
                </Link>
              </li>
            ))}
            {GUIDES.filter((o) => o.slug !== g.slug)
              .slice(0, 2)
              .map((o) => (
                <li key={o.slug}>
                  <Link href={`/guides/${o.slug}`}>{o.title}</Link>
                </li>
              ))}
            <li>
              <Link href="/guides">All guides</Link>
            </li>
          </ul>
        </Block>

        <NextStep
          title="Try basefyio on the free plan"
          text="Create a project and get a database, auth, storage and a REST API."
          href={getAppSignupUrl()}
          label="Start a project"
        />
      </Container>
    </SiteShell>
  );
}
