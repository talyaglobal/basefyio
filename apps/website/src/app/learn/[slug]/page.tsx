import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs, sectionTrail } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { localizeRecord } from "@/lib/i18n/translated-text";
import { Block, LinkRow, Measure, NextStep, PageHeader } from "@/components/page/parts";
import { definedTermSchema, techArticleSchema } from "@/lib/seo/json-ld";
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";
import { planLineArgs } from "@/lib/about-plan-args";
import { PLAN_DATA } from "@/lib/content/plan-facts";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { getTerm, getTermSlugs } from "@/lib/content/glossary";
import { Callout } from "@/ui/callout";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { RecordText } from "@/ui/record-text";

type Params = { params: Promise<{ slug: string }> };

/** 40-60 word quotable summary: the definition, extended with body sentences until it is long enough. */
function summaryOf(definition: string, body: string[]): string {
  const words = (x: string) => x.split(/\s+/).filter(Boolean).length;
  let out = definition.trim();
  const sentences = (body[0] ?? "").match(/[^.!?]+[.!?]+/g) ?? [];
  for (const sentence of sentences) {
    if (words(out) >= 40) break;
    if (words(`${out} ${sentence.trim()}`) > 60) break;
    out = `${out} ${sentence.trim()}`;
  }
  return out;
}

export function generateStaticParams() {
  return getTermSlugs().map((slug) => ({ slug }));
}

/** The record in the reader's language, or in English while it has no translation. */
async function find(slug: string) {
  const record = getTerm(slug);
  return record && localizeRecord("learn", record, (await getSiteLocale()).locale);
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const t = await find(params.slug);
  if (!t) {
    const meta = await getTranslations("content.meta");
    return { title: meta("notFound"), robots: { index: false } };
  }

  const text = await getHeadTranslations("content.term.meta");

  return buildMetadata({
    path: `/learn/${t.slug}`,
    title: text("title", { term: `${t.term}${t.aka ? ` (${t.aka})` : ""}` }),
    description: t.definition,
    keywords: [t.term, ...(t.aka ? [t.aka] : []), "definition", "meaning"],
  });
}

export default async function TermPage(props: Params) {
  const params = await props.params;
  const t = await find(params.slug);
  if (!t) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/learn/${t.slug}`;
  const signupUrl = getAppSignupUrl();
  const related = (await Promise.all(t.related.map(find))).filter((x): x is NonNullable<typeof x> => Boolean(x));

  const [language, { contentLocale }] = await Promise.all([recordLanguage(), getSiteLocale()]);
  const body = language(`/learn/${t.slug}`);
  const [text, head, pages, locale, trail] = await Promise.all([
    getTranslations("content.term"),
    getHeadTranslations("content"),
    getTranslations("shell.nav.items"),
    getLocale(),
    sectionTrail(base, "learn"),
  ]);

  return (
    <SiteShell>
      <JsonLd
        data={techArticleSchema({
          url,
          headline: head("term.meta.title", { term: t.term }),
          description: t.definition,
          datePublished: GEO_PASS_UPDATED,
          dateModified: GEO_PASS_UPDATED,
          siteUrl: base,
          about: t.term,
        })}
      />
      <JsonLd
        data={definedTermSchema({
          name: t.term,
          description: t.definition,
          url,
          setName: head("terms.meta.name"),
          siteUrl: base,
        })}
      />

      <Container as="article" className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            ...trail,
            { name: t.term, url, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader
          title={t.aka ? `${t.term} (${t.aka})` : t.term}
          language={body}
          meta={text.rich("written", {
            date: formatDate(GEO_PASS_UPDATED, locale),
            time: (words) => <time dateTime={GEO_PASS_UPDATED}>{words}</time>,
          })}
        >
          <Callout label={text("summary")} className="mt-6 max-w-[45rem]">
            <p className="text-prose-lg">{summaryOf(t.definition, t.body)}</p>
          </Callout>
        </PageHeader>

        <Measure>
          <Prose size="lg" {...body}>
            {t.body.map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </Prose>
        </Measure>

        {related.length > 0 && (
          <Block title={text("related")}>
            <LinkRow items={related.map((r) => ({ href: `/learn/${r.slug}`, label: r.term, language: language(`/learn/${r.slug}`) }))} />
          </Block>
        )}

        <Block title={text("numbers")}>
          <p className="max-w-[45rem] text-prose text-muted-foreground">
            <RecordText language={body}>{head("planLine", planLineArgs(PLAN_DATA, contentLocale))}</RecordText> {text.rich("pricing", { link: (words) => <Link href="/docs/pricing-and-limits">{words}</Link> })}
          </p>
        </Block>

        {t.seeAlso && t.seeAlso.length > 0 && (
          <Block title={text("inBasefyio", { term: t.term })}>
            <LinkRow items={t.seeAlso.map((link) => ({ href: link.href, label: link.label }))} language={body} />
          </Block>
        )}

        <NextStep
          title={text("nextTitle")}
          text={text("nextText")}
          href={signupUrl}
          label={pages("start.label")}
        />
      </Container>
    </SiteShell>
  );
}
