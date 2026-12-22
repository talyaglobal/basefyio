import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import {
  Block,
  FaqList,
  LinkRow,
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
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";
import { PLAN_FACT_LINE } from "@/lib/content/plan-facts";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { docsUrl } from "@/lib/public-hosts";
import {
  COMPARISONS,
  COMPARISONS_FILE_REVIEWED,
  getComparison,
  getComparisonSlugs,
} from "@/lib/content/comparisons";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getComparisonSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const c = getComparison(params.slug);
  if (!c) return { title: "Not found", robots: { index: false } };

  return buildMetadata({
    path: `/compare/${c.slug}`,
    title: c.title,
    description: c.description,
    keywords: [`basefyio vs ${c.competitor}`],
  });
}

export default async function ComparisonPage(props: Params) {
  const params = await props.params;
  const c = getComparison(params.slug);
  if (!c) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/compare/${c.slug}`;
  const signupUrl = getAppSignupUrl();
  const updated = c.lastUpdated ?? GEO_PASS_UPDATED;
  const reviewed = c.lastUpdated ?? COMPARISONS_FILE_REVIEWED;

  const body = await bodyLanguage(`/compare/${c.slug}`);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(c.faqs)} />
      <JsonLd
        data={pageArticleSchema({
          url,
          headline: c.title,
          description: c.description,
          datePublished: updated,
          dateModified: updated,
          siteUrl: base,
        })}
      />

      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Compare", url: `${base}/compare` },
            { name: `vs. ${c.competitor}`, url },
          ]}
        />

        <PageHeader
          title={c.title}
          lead={c.quickAnswer ?? c.intro}
          meta={
            <>
              Written by the basefyio team. Last updated:{" "}
              <time dateTime={updated}>{formatLongDate(updated)}</time>
            </>
          }
        >
          {c.quickAnswer ? (
            <p className="mt-4 max-w-[42rem] text-prose-lg text-muted-foreground">
              {c.intro}
            </p>
          ) : null}
        </PageHeader>

        <Block title="Summary verdict" first>
          <Measure>
            <p className="text-prose text-foreground">
              {c.quickAnswer ?? c.positioning} {PLAN_FACT_LINE}
            </p>
            {c.quickAnswer ? (
              <>
                <Heading level={3} size="doc-h3" className="mb-2 mt-6">
                  How basefyio is different
                </Heading>
                <p className="text-prose text-muted-foreground">
                  {c.positioning}
                </p>
              </>
            ) : null}
          </Measure>
        </Block>

        <Block title="Feature comparison">
          <TableSurface>
            <Table
              caption={`basefyio and ${c.competitor}, feature by feature`}
              density="prose"
              source={{
                label: c.sources
                  ? "The competitor pages listed under Sources"
                  : "The competitor's public documentation, linked in the table",
                href: c.sources ? "#sources" : undefined,
              }}
              sourceDate={reviewed}
              sourceDateLabel="Last reviewed"
            >
              <THead>
                <Tr>
                  <Th>Feature</Th>
                  <Th>basefyio</Th>
                  <Th>{c.competitor}</Th>
                </Tr>
              </THead>
              <TBody>
                {c.rows.map((row) => (
                  <Tr key={row.feature}>
                    <Th scope="row" className="w-[22%]">
                      {row.feature}
                    </Th>
                    <Td className="w-[39%]">{row.basefyio}</Td>
                    <Td className="w-[39%]">
                      {row.competitorSource ? (
                        <Link href={row.competitorSource} newTab>
                          {row.competitor}
                        </Link>
                      ) : (
                        row.competitor
                      )}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableSurface>
        </Block>

        {c.whenCompetitor && c.whenBasefyio ? (
          <>
            <Block title={`When to choose ${c.competitor}`}>
              <Prose size="lg" className="text-muted-foreground">
                <ul>
                  {c.whenCompetitor.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Prose>
            </Block>
            <Block title="When to choose basefyio">
              <Prose size="lg" className="text-muted-foreground">
                <ul>
                  {c.whenBasefyio.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Prose>
            </Block>
          </>
        ) : null}

        <Block title="Frequently asked questions">
          <FaqList faqs={c.faqs} />
        </Block>

        {c.sources ? (
          <Block title="Sources" id="sources">
            <Measure>
              <SourceList sources={c.sources} />
              <p className="mt-3 text-body-sm text-muted-foreground">
                Competitor details come from their public documentation and can
                change. Check their pages for the current state. See also{" "}
                <Link href="/guides/best-backend-database-for-startups">
                  the best backend for startups guide
                </Link>{" "}
                and <Link href="/">what basefyio is</Link>.
              </p>
            </Measure>
          </Block>
        ) : null}

        <Block title="More comparisons">
          <LinkRow
            items={COMPARISONS.filter((o) => o.slug !== c.slug).map((o) => ({
              href: `/compare/${o.slug}`,
              label: `basefyio vs. ${o.competitor}`,
            }))}
          />
        </Block>

        <Measure>
          <p className="text-body-sm text-muted-foreground">
            {c.competitor} and its logo are trademarks of their respective owners. basefyio is not
            affiliated with or endorsed by {c.competitor}.
          </p>
        </Measure>

        <NextStep
          title="Try basefyio for your next project"
          text="Database, auth, storage and a REST API, in one project."
          href={signupUrl}
          label="Start a project"
          also={{ href: docsUrl(), label: "Read the docs" }}
        />
      </Container>
    </SiteShell>
  );
}
