import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Block, FaqList, LinkRow, Measure, NextStep, PageHeader, PointList } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { faqSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { guessLang } from "@/lib/code-lang";
import {
  INTEGRATIONS,
  getIntegration,
  getIntegrationSlugs,
} from "@/lib/content/integrations";
import { CodeBlock } from "@/ui/code-block";
import { Container } from "@/ui/container";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getIntegrationSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const i = getIntegration(params.slug);
  if (!i) {
    const meta = await getTranslations("content.meta");
    return { title: meta("notFound"), robots: { index: false } };
  }

  return buildMetadata({
    path: `/integrations/${i.slug}`,
    title: i.title,
    description: i.description,
    keywords: [`${i.name} backend`, `basefyio ${i.name}`, `${i.name} database`],
  });
}

export default async function IntegrationPage(props: Params) {
  const params = await props.params;
  const i = getIntegration(params.slug);
  if (!i) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/integrations/${i.slug}`;
  const signupUrl = getAppSignupUrl();

  const body = await bodyLanguage(`/integrations/${i.slug}`);
  const [t, shared, crumbs, pages] = await Promise.all([
    getTranslations("content.integration"),
    getTranslations("content"),
    getTranslations("content.breadcrumbs"),
    getTranslations("shell.nav.items"),
  ]);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(i.faqs)} />

      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), url: `${base}/` },
            { name: pages("integrations.label"), url: `${base}/integrations` },
            { name: i.name, url },
          ]}
        />

        <PageHeader title={i.title} lead={i.intro} />

        <Measure className="max-w-[48rem]">
          <Block title={t("install")} first>
            <CodeBlock code={i.install} lang={guessLang(i.install)} />
          </Block>

          <Block title={i.setupTitle}>
            <CodeBlock code={i.setup} lang={guessLang(i.setup)} />
            <p className="mt-3 text-body-sm text-muted-foreground">{i.setupNote}</p>
          </Block>

          <Block title={i.usageTitle}>
            <CodeBlock code={i.usage} lang={guessLang(i.usage)} />
          </Block>
        </Measure>

        <div className="mt-10 md:mt-12">
          <PointList items={i.benefits} />
        </div>

        <Block title={shared("faq")}>
          <FaqList faqs={i.faqs} />
        </Block>

        <Block title={t("others")}>
          <LinkRow
            items={INTEGRATIONS.filter((o) => o.slug !== i.slug).map((o) => ({
              href: `/integrations/${o.slug}`,
              label: o.name,
            }))}
          />
        </Block>

        <NextStep
          title={t("nextTitle", { name: i.name })}
          text={shared("stack")}
          href={signupUrl}
          label={pages("start.label")}
        />
      </Container>
    </SiteShell>
  );
}
