import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs, sectionTrail } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import {
  Block,
  FaqList,
  LinkRow,
  Measure,
  NextStep,
  PageHeader,
  SourceList,
  TableSurface,
} from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { localizeRecord } from "@/lib/i18n/translated-text";
import { faqSchema, pageArticleSchema } from "@/lib/seo/json-ld";
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";
import { planLineArgs } from "@/lib/about-plan-args";
import { PLAN_DATA } from "@/lib/content/plan-facts";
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

/** The record in the reader's language, or in English while it has no translation. */
async function find(slug: string) {
  const record = getComparison(slug);
  return record && localizeRecord("compare", record, (await getSiteLocale()).locale);
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const c = await find(params.slug);
  if (!c) {
    const meta = await getTranslations("content.meta");
    return { title: meta("notFound"), robots: { index: false } };
  }

  return buildMetadata({
    path: `/compare/${c.slug}`,
    title: c.title,
    description: c.description,
    keywords: [`basefyio vs ${c.competitor}`],
  });
}

export default async function ComparisonPage(props: Params) {
  const params = await props.params;
  const c = await find(params.slug);
  if (!c) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/compare/${c.slug}`;
  const signupUrl = getAppSignupUrl();
  const updated = c.lastUpdated ?? GEO_PASS_UPDATED;
  const reviewed = c.lastUpdated ?? COMPARISONS_FILE_REVIEWED;

  const [language, { contentLocale }] = await Promise.all([recordLanguage(), getSiteLocale()]);
  const body = language(`/compare/${c.slug}`);
  const [t, head, own, shared, pages, closing, locale, trail] = await Promise.all([
    getTranslations("content.compare"),
    getHeadTranslations("content.compare"),
    getHeadTranslations("content"),
    getTranslations("content"),
    getTranslations("shell.nav.items"),
    getTranslations("shell.closing"),
    getLocale(),
    sectionTrail(base, "compare"),
  ]);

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

      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            ...trail,
            { name: t("breadcrumb", { competitor: c.competitor }), url, schemaName: head("breadcrumb", { competitor: c.competitor }) },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader
          title={c.title}
          lead={c.quickAnswer ?? c.intro}
          language={body}
          meta={t.rich("written", {
            date: formatDate(updated, locale),
            time: (words) => <time dateTime={updated}>{words}</time>,
          })}
        >
          {c.quickAnswer ? (
            <p className="mt-4 max-w-[42rem] text-prose-lg text-muted-foreground" {...body}>
              {c.intro}
            </p>
          ) : null}
        </PageHeader>

        <Block title={t("verdict")} first>
          <Measure>
            <p className="text-prose text-foreground" {...body}>
              {c.quickAnswer ?? c.positioning} {own("planLine", planLineArgs(PLAN_DATA, contentLocale))}
            </p>
            {c.quickAnswer ? (
              <>
                <Heading level={3} size="doc-h3" className="mb-2 mt-6">
                  {t("different")}
                </Heading>
                <p className="text-prose text-muted-foreground" {...body}>
                  {c.positioning}
                </p>
              </>
            ) : null}
          </Measure>
        </Block>

        <Block title={t("comparison")}>
          <TableSurface>
            <Table
              caption={t("caption", { competitor: c.competitor })}
              density="prose"
              source={{
                label: c.sources ? t("sourcePages") : t("sourceDocs"),
                href: c.sources ? "#sources" : undefined,
              }}
              sourceDate={reviewed}
              sourceDateLabel="Last reviewed"
            >
              <THead>
                <Tr>
                  <Th>{t("feature")}</Th>
                  <Th>basefyio</Th>
                  <Th>{c.competitor}</Th>
                </Tr>
              </THead>
              <TBody {...body}>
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
            <Block title={t("chooseCompetitor", { competitor: c.competitor })}>
              <Prose size="lg" className="text-muted-foreground" {...body}>
                <ul>
                  {c.whenCompetitor.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Prose>
            </Block>
            <Block title={t("chooseBasefyio")}>
              <Prose size="lg" className="text-muted-foreground" {...body}>
                <ul>
                  {c.whenBasefyio.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Prose>
            </Block>
          </>
        ) : null}

        <Block title={shared("faq")}>
          <FaqList faqs={c.faqs} language={body} />
        </Block>

        {c.sources ? (
          <Block title={shared("sources")} id="sources">
            <Measure>
              <SourceList sources={c.sources} language={body} />
              <p className="mt-3 text-body-sm text-muted-foreground">
                {t.rich("sourcesNote", {
                  guide: (words) => <Link href="/guides/best-backend-database-for-startups">{words}</Link>,
                  home: (words) => <Link href="/">{words}</Link>,
                })}
              </p>
            </Measure>
          </Block>
        ) : null}

        <Block title={t("more")}>
          <LinkRow
            items={COMPARISONS.filter((o) => o.slug !== c.slug).map((o) => ({
              href: `/compare/${o.slug}`,
              label: t("versus", { competitor: o.competitor }),
            }))}
          />
        </Block>

        <Measure>
          <p className="text-body-sm text-muted-foreground">
            {t("trademark", { competitor: c.competitor })}
          </p>
        </Measure>

        <NextStep
          title={t("nextTitle")}
          text={shared("stack")}
          href={signupUrl}
          label={pages("start.label")}
          also={{ href: docsUrl(), label: closing("docs") }}
        />
      </Container>
    </SiteShell>
  );
}
