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
import { USE_CASES, getUseCase, getUseCaseSlugs } from "@/lib/content/use-cases";
import { CodeBlock } from "@/ui/code-block";
import { Container } from "@/ui/container";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getUseCaseSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const u = getUseCase(params.slug);
  if (!u) {
    const meta = await getTranslations("content.meta");
    return { title: meta("notFound"), robots: { index: false } };
  }

  return buildMetadata({
    path: `/use-cases/${u.slug}`,
    title: u.title,
    description: u.description,
    keywords: [`backend for ${u.label}`, `${u.label} backend`],
  });
}

export default async function UseCasePage(props: Params) {
  const params = await props.params;
  const u = getUseCase(params.slug);
  if (!u) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/use-cases/${u.slug}`;
  const signupUrl = getAppSignupUrl();

  const body = await bodyLanguage(`/use-cases/${u.slug}`);
  const [t, shared, crumbs, pages] = await Promise.all([
    getTranslations("content.useCase"),
    getTranslations("content"),
    getTranslations("content.breadcrumbs"),
    getTranslations("shell.nav.items"),
  ]);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(u.faqs)} />

      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), url: `${base}/` },
            { name: pages("useCases.label"), url: `${base}/use-cases` },
            { name: u.label, url },
          ]}
        />

        <PageHeader title={u.title} lead={u.intro} />

        <PointList items={u.benefits} />

        <Block title={u.codeTitle}>
          <Measure className="max-w-[48rem]">
            <CodeBlock code={u.code} lang={guessLang(u.code)} />
          </Measure>
        </Block>

        <Block title={shared("faq")}>
          <FaqList faqs={u.faqs} />
        </Block>

        <Block title={t("more")}>
          <LinkRow
            items={USE_CASES.filter((o) => o.slug !== u.slug).map((o) => ({ href: `/use-cases/${o.slug}`, label: o.label }))}
          />
        </Block>

        <NextStep
          title={t("nextTitle")}
          text={t("nextText", { kind: u.label.toLowerCase() })}
          href={signupUrl}
          label={pages("start.label")}
        />
      </Container>
    </SiteShell>
  );
}
