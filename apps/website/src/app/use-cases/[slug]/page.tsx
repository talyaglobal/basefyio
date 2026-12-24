import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs, sectionTrail } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Block, FaqList, LinkRow, Measure, NextStep, PageHeader, PointList } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { localizeRecord } from "@/lib/i18n/translated-text";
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

/** The record in the reader's language, or in English while it has no translation. */
async function find(slug: string) {
  const record = getUseCase(slug);
  return record && localizeRecord("use-cases", record, (await getSiteLocale()).locale);
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const u = await find(params.slug);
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
  const u = await find(params.slug);
  if (!u) notFound();

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/use-cases/${u.slug}`;
  const signupUrl = getAppSignupUrl();

  const [language, { locale }] = await Promise.all([recordLanguage(), getSiteLocale()]);
  const body = language(`/use-cases/${u.slug}`);
  const [t, shared, pages, trail] = await Promise.all([
    getTranslations("content.useCase"),
    getTranslations("content"),
    getTranslations("shell.nav.items"),
    sectionTrail(base, "useCases"),
  ]);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(u.faqs)} />

      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            ...trail,
            { name: u.label, url, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader title={u.title} lead={u.intro} language={body} />

        <PointList items={u.benefits} language={body} />

        <Block title={u.codeTitle} titleLanguage={body}>
          <Measure className="max-w-[48rem]">
            <CodeBlock code={u.code} lang={guessLang(u.code)} />
          </Measure>
        </Block>

        <Block title={shared("faq")}>
          <FaqList faqs={u.faqs} language={body} />
        </Block>

        <Block title={t("more")}>
          <LinkRow
            items={USE_CASES.filter((o) => o.slug !== u.slug).map((o) => ({
              href: `/use-cases/${o.slug}`,
              label: localizeRecord("use-cases", o, locale).label,
              language: language(`/use-cases/${o.slug}`),
            }))}
          />
        </Block>

        <NextStep
          title={t("nextTitle")}
          text={t(`nextText.${u.slug}` as Parameters<typeof t>[0])}
          href={signupUrl}
          label={pages("start.label")}
        />
      </Container>
    </SiteShell>
  );
}
