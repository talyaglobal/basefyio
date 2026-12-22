import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { Block, LinkRow, Measure, NextStep, PageHeader, formatLongDate } from "@/components/page/parts";
import { definedTermSchema, techArticleSchema } from "@/lib/seo/json-ld";
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";
import { PLAN_FACT_LINE } from "@/lib/content/plan-facts";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { getTerm, getTermSlugs } from "@/lib/content/glossary";
import { Callout } from "@/ui/callout";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";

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

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const t = getTerm(params.slug);
  if (!t) return { title: "Not found", robots: { index: false } };

  return buildMetadata({
    path: `/learn/${t.slug}`,
    title: `What is ${t.term}${t.aka ? ` (${t.aka})` : ""}?`,
    description: t.definition,
    keywords: [t.term, ...(t.aka ? [t.aka] : []), "definition", "meaning"],
  });
}

export default async function TermPage(props: Params) {
  const params = await props.params;
  const t = getTerm(params.slug);
  if (!t) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/learn/${t.slug}`;
  const signupUrl = getAppSignupUrl();
  const related = t.related
    .map((slug) => getTerm(slug))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const body = await bodyLanguage(`/learn/${t.slug}`);

  return (
    <SiteShell>
      <JsonLd
        data={techArticleSchema({
          url,
          headline: `What is ${t.term}?`,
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
          siteUrl: base,
        })}
      />

      <Container as="article" {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: "Home", url: `${base}/` },
            { name: "Learn", url: `${base}/learn` },
            { name: t.term, url },
          ]}
        />

        <PageHeader
          title={t.aka ? `${t.term} (${t.aka})` : t.term}
          meta={
            <>
              Written by the basefyio team. Last updated:{" "}
              <time dateTime={GEO_PASS_UPDATED}>{formatLongDate(GEO_PASS_UPDATED)}</time>.
            </>
          }
        >
          <Callout label="In short" className="mt-6 max-w-[45rem]">
            <p className="text-prose-lg">{summaryOf(t.definition, t.body)}</p>
          </Callout>
        </PageHeader>

        <Measure>
          <Prose size="lg">
            {t.body.map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </Prose>
        </Measure>

        {related.length > 0 && (
          <Block title="Related terms">
            <LinkRow items={related.map((r) => ({ href: `/learn/${r.slug}`, label: r.term }))} />
          </Block>
        )}

        <Block title="basefyio in numbers">
          <p className="max-w-[45rem] text-prose text-muted-foreground">
            {PLAN_FACT_LINE} See <Link href="/docs/pricing-and-limits">pricing and limits</Link>.
          </p>
        </Block>

        {t.seeAlso && t.seeAlso.length > 0 && (
          <Block title={`${t.term} in basefyio`}>
            <LinkRow items={t.seeAlso.map((link) => ({ href: link.href, label: link.label }))} />
          </Block>
        )}

        <NextStep
          title="See it in practice"
          text="basefyio gives you a database, auth, storage and a REST API in one project."
          href={signupUrl}
          label="Start a project"
        />
      </Container>
    </SiteShell>
  );
}
