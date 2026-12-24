import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Block, FaqList, Measure, NextStep, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { formatDate } from "@/lib/i18n/dates";
import { bodyLanguage, getSiteLocale } from "@/lib/i18n/server";
import { faqSchema, pageArticleSchema } from "@/lib/seo/json-ld";
import { GUIDE_STARTUP_BACKEND_UPDATED } from "@/lib/seo/dates";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

const PATH = "/guides/best-backend-database-for-startups";
const UPDATED = GUIDE_STARTUP_BACKEND_UPDATED;

/** The words of each row are in messages/en/startupGuide.json, `options.rows`; the checked facts behind them are here. */
const OPTIONS = [
  { key: "basefyio", name: "basefyio", url: "/" },
  // Supabase: CHECKED 2026-11-26: Supabase docs: full Postgres database per project, auth, storage, realtime, edge functions.
  // Supabase: CHECKED 2026-11-26: Docker is the recommended self-hosting way.
  { key: "supabase", name: "Supabase", url: "https://supabase.com/docs" },
  // Firebase: CHECKED 2026-11-26: Firestore is a NoSQL database; the emulators must not be used as self-hosted versions.
  { key: "firebase", name: "Firebase", url: "https://firebase.google.com/docs" },
  // Appwrite: CHECKED 2026-11-26: managed databases behind the Appwrite API; native SQL engines on dedicated infrastructure.
  { key: "appwrite", name: "Appwrite", url: "https://appwrite.io/docs" },
  // PocketBase: CHECKED 2026-11-26: embedded SQLite; its docs say it is not yet recommended for production-critical applications.
  { key: "pocketbase", name: "PocketBase", url: "https://pocketbase.io/docs/" },
  // Neon: CHECKED 2026-11-26: Neon docs index lists Postgres, managed auth, a Data API, realtime, functions and object storage.
  { key: "neon", name: "Neon", url: "https://neon.com/docs" },
] as const;

const QUESTIONS = ["best", "sqlOrNosql", "worthIt", "basefyio"] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("startupGuide.meta");
  return buildMetadata({
    path: PATH,
    title: t("title"),
    description: t("description"),
    type: "article",
    publishedTime: UPDATED,
    modifiedTime: UPDATED,
    keywords: ["best database for startups", "best backend for startups", "BaaS comparison"],
  });
}

export default async function StartupBackendGuide() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}${PATH}`;
  const signupUrl = getAppSignupUrl();

  const [body, { contentLocale }, t, crumbs, headCrumbs] = await Promise.all([
    bodyLanguage(PATH),
    getSiteLocale(),
    getHeadTranslations("startupGuide"),
    getTranslations("content.breadcrumbs"),
    getHeadTranslations("content.breadcrumbs"),
  ]);
  const faqs = QUESTIONS.map((q) => ({ question: t(`faqs.${q}.question`), answer: t(`faqs.${q}.answer`) }));
  const rich = {
    strong: (words: ReactNode) => <strong>{words}</strong>,
    supabase: (words: ReactNode) => <Link href="/compare/basefyio-vs-supabase">{words}</Link>,
    firebase: (words: ReactNode) => <Link href="/compare/basefyio-vs-firebase">{words}</Link>,
    appwrite: (words: ReactNode) => <Link href="/compare/basefyio-vs-appwrite">{words}</Link>,
    compare: (words: ReactNode) => <Link href="/compare">{words}</Link>,
  };

  return (
    <SiteShell>
      <JsonLd data={faqSchema(faqs)} />
      <JsonLd
        data={pageArticleSchema({
          url,
          headline: t("meta.title"),
          description: t("meta.description"),
          datePublished: UPDATED,
          dateModified: UPDATED,
          siteUrl: base,
        })}
      />
      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), schemaName: headCrumbs("home"), url: `${base}/` },
            { name: t("meta.title"), url, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader
          title={t("title")}
          lead={t("lead")}
          meta={t.rich("written", { date: formatDate(UPDATED, contentLocale), time: (words) => <time dateTime={UPDATED}>{words}</time> })}
        />

        <Block title={t("options.title")} first>
          <Table
            caption={t("options.caption")}
            density="prose"
            source={{ label: t("options.source"), language: body }}
            sourceDate={UPDATED}
            sourceDateLabel="Last reviewed"
          >
            <THead>
              <Tr>
                <Th>{t("options.columns.option")}</Th>
                <Th>{t("options.columns.bestFor")}</Th>
                <Th>{t("options.columns.data")}</Th>
                <Th>{t("options.columns.selfHost")}</Th>
                <Th>{t("options.columns.included")}</Th>
              </Tr>
            </THead>
            <TBody>
              {OPTIONS.map((o) => (
                <Tr key={o.key}>
                  <Th scope="row">
                    <Link href={o.url} newTab={o.url.startsWith("http")}>
                      {o.name}
                    </Link>
                  </Th>
                  <Td>{t(`options.rows.${o.key}.bestFor`)}</Td>
                  <Td>{t(`options.rows.${o.key}.data`)}</Td>
                  <Td>{t(`options.rows.${o.key}.selfHost`)}</Td>
                  <Td>{t(`options.rows.${o.key}.included`)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          <p className="mt-3 max-w-[45rem] text-body-sm text-muted-foreground">{t("options.note")}</p>
        </Block>

        <Block title={t("choose.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <ul>
                <li>{t.rich("choose.item1", rich)}</li>
                <li>{t.rich("choose.item2", rich)}</li>
                <li>{t.rich("choose.item3", rich)}</li>
                <li>{t.rich("choose.item4", rich)}</li>
                <li>{t.rich("choose.item5", rich)}</li>
              </ul>
            </Prose>
          </Measure>
        </Block>

        <Block title={t("fit.title")}>
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>{t("fit.text")}</p>
              <p>{t.rich("fit.text2", rich)}</p>
            </Prose>
          </Measure>
        </Block>

        <Block title={t("faqTitle")}>
          <FaqList faqs={faqs} />
        </Block>

        <NextStep
          title={t("next.title")}
          text={t("next.text")}
          href={signupUrl}
          label={t("next.action")}
        />
      </Container>
    </SiteShell>
  );
}
