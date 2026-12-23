import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Block, FaqList, Measure, NextStep, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { formatDate } from "@/lib/i18n/dates";
import { bodyLanguage } from "@/lib/i18n/server";
import { faqSchema, pageArticleSchema } from "@/lib/seo/json-ld";
import { GUIDE_STARTUP_BACKEND_UPDATED } from "@/lib/seo/dates";
import { getSiteUrlFromRequest, getAppSignupUrl } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

const PATH = "/guides/best-backend-database-for-startups";
const TITLE = "Best Backend and Database for Startups";
const DESCRIPTION =
  "How to pick a database and backend platform for a startup: Supabase, Firebase, Appwrite, PocketBase, Neon and basefyio compared, with who each one suits.";
const UPDATED = GUIDE_STARTUP_BACKEND_UPDATED;

const FAQS = [
  {
    question: "What is the best database for a startup?",
    answer:
      "For most startups with structured data, a managed SQL database is the safest default because the data model survives product changes and every tool speaks SQL. Add a backend platform on top if you also want auth, storage and an API without building them.",
  },
  {
    question: "Should a startup use SQL or NoSQL?",
    answer:
      "Start with SQL unless your data is genuinely document-shaped or you depend on offline mobile sync. Relational data, reporting and migrations are easier on SQL, and you can still store JSON where you need flexibility.",
  },
  {
    question: "Is a backend-as-a-service worth it for an early-stage startup?",
    answer:
      "Usually yes. Authentication, file storage and an API are the same work for every product, and a BaaS lets a small team ship them in days. Check how hard it is to leave before you commit: standard SQL data and a self-hosting option keep that cost low.",
  },
  {
    question: "Where does basefyio fit?",
    answer:
      "basefyio suits teams that want its own SQL database per project, a self-hostable stack, and built-in AI search and automation. It is newer than the big names, so weigh the smaller community against your risk tolerance.",
  },
];

const OPTIONS: {
  name: string;
  url: string;
  bestFor: string;
  data: string;
  selfHost: string;
  batteries: string;
}[] = [
  {
    name: "basefyio",
    url: "/",
    bestFor: "Teams that want SQL per project and the option to self-host",
    data: "Its own SQL database per project, plus optional document collections",
    selfHost: "Yes, Docker Compose",
    batteries: "Auth, storage, REST API, realtime, SDK, CLI",
  },
  {
    name: "Supabase",
    url: "https://supabase.com/docs",
    bestFor: "Teams that want the most established SQL-based platform",
    // CHECKED 2026-11-26: Supabase docs: full Postgres database per project, auth, storage, realtime, edge functions.
    data: "SQL database per project",
    // CHECKED 2026-11-26: Docker is the recommended self-hosting way.
    selfHost: "Yes, via Docker",
    batteries: "Auth, storage, realtime, edge functions",
  },
  {
    name: "Firebase",
    url: "https://firebase.google.com/docs",
    bestFor: "Mobile-first apps with document-shaped data",
    // CHECKED 2026-11-26: Firestore is a NoSQL database; the emulators must not be used as self-hosted versions.
    data: "NoSQL databases (Firestore, Realtime Database)",
    selfHost: "No, Google-managed; emulators are for local development",
    batteries: "Auth, storage, functions, hosting, mobile SDKs",
  },
  {
    name: "Appwrite",
    url: "https://appwrite.io/docs",
    bestFor: "Multi-platform apps that want many client SDKs",
    // CHECKED 2026-11-26: managed databases behind the Appwrite API; native SQL engines on dedicated infrastructure.
    data: "Managed databases behind its API and SDKs; native SQL engines on dedicated infrastructure",
    selfHost: "Yes, via Docker",
    batteries: "Auth, storage, functions, realtime, messaging",
  },
  {
    name: "PocketBase",
    url: "https://pocketbase.io/docs/",
    bestFor: "Small projects and prototypes on one server",
    // CHECKED 2026-11-26: embedded SQLite; its docs say it is not yet recommended for production-critical applications.
    data: "Embedded SQLite",
    selfHost: "Yes, that is the model",
    batteries: "Auth, files, realtime, admin UI",
  },
  {
    name: "Neon",
    url: "https://neon.com/docs",
    bestFor: "Teams that want a managed, serverless database with branching",
    // CHECKED 2026-11-26: Neon docs index lists Postgres, managed auth, a Data API, realtime, functions and object storage.
    data: "Managed SQL database with branching",
    selfHost: "Managed service",
    batteries: "Database plus managed auth, Data API, realtime, functions and object storage (per its docs)",
  },
];

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: PATH,
    title: TITLE,
    description: DESCRIPTION,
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

  const [body, crumbs, headCrumbs] = await Promise.all([
    bodyLanguage(PATH),
    getTranslations("content.breadcrumbs"),
    getHeadTranslations("content.breadcrumbs"),
  ]);

  return (
    <SiteShell>
      <JsonLd data={faqSchema(FAQS)} />
      <JsonLd
        data={pageArticleSchema({
          url,
          headline: TITLE,
          description: DESCRIPTION,
          datePublished: UPDATED,
          dateModified: UPDATED,
          siteUrl: base,
        })}
      />
      <Container {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), schemaName: headCrumbs("home"), url: `${base}/` },
            { name: TITLE, url, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader
          title="Best database and backend for startups"
          lead="For most startups the best choice is a managed SQL database wrapped in a backend platform that already provides authentication, file storage and an API. Supabase is the most established option; Firebase suits mobile-first apps with document data; basefyio, Appwrite and PocketBase suit teams that want to self-host."
          meta={
            <>
              Last updated: <time dateTime={UPDATED}>{formatDate(UPDATED, "en")}</time>. Written by the basefyio team, so
              read our own entry with that in mind.
            </>
          }
        />

        <Block title="The options at a glance" first>
          <Table
            caption="Six backend options for a startup"
            density="prose"
            source={{ label: "Each project's public documentation, linked in the first column", language: body }}
            sourceDate={UPDATED}
            sourceDateLabel="Last reviewed"
          >
            <THead>
              <Tr>
                <Th>Option</Th>
                <Th>Best for</Th>
                <Th>Data model</Th>
                <Th>Self-host</Th>
                <Th>Included</Th>
              </Tr>
            </THead>
            <TBody>
              {OPTIONS.map((o) => (
                <Tr key={o.name}>
                  <Th scope="row">
                    <Link href={o.url} newTab={o.url.startsWith("http")}>
                      {o.name}
                    </Link>
                  </Th>
                  <Td>{o.bestFor}</Td>
                  <Td>{o.data}</Td>
                  <Td>{o.selfHost}</Td>
                  <Td>{o.batteries}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          <p className="mt-3 max-w-[45rem] text-body-sm text-muted-foreground">
            Competitor details come from each project&apos;s public documentation (linked above) and change over time.
            Check pricing and limits on their pages.
          </p>
        </Block>

        <Block title="How to choose">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <ul>
                <li>
                  <strong>Pick SQL unless you have a reason not to.</strong> Relational data, reporting and migrations
                  are easier, and SQL data is portable.
                </li>
                <li>
                  <strong>Check how you would leave.</strong> Standard SQL data and a self-hosting option keep the cost
                  of switching low.
                </li>
                <li>
                  <strong>Match the SDKs to your client.</strong> Native mobile teams often prefer Firebase or Appwrite
                  SDKs; web teams are well served by all of them.
                </li>
                <li>
                  <strong>Price the second year, not the first.</strong> Compare what database size, egress and requests
                  cost once you have users, on each pricing page.
                </li>
                <li>
                  <strong>Weigh maturity honestly.</strong> A younger platform can fit better, but it carries more risk
                  than an established one.
                </li>
              </ul>
            </Prose>
          </Measure>
        </Block>

        <Block title="Where basefyio fits, and where it does not">
          <Measure>
            <Prose size="lg" className="text-muted-foreground">
              <p>
                basefyio gives every project its own SQL database, an isolated authentication realm, S3-compatible
                object storage and an auto-generated REST API, with a JavaScript/TypeScript SDK and a CLI. The server is
                open source under AGPL-3.0-or-later and runs on your own infrastructure with Docker Compose, or you can
                use the hosted service. It also adds automation flows, AI search and an App Builder, and it can import
                an existing Supabase project.
              </p>
              <p>
                It is not the right pick if you need the largest community and ecosystem today, or native mobile SDKs. See the head-to-head pages:{" "}
                <Link href="/compare/basefyio-vs-supabase">basefyio vs. Supabase</Link>,{" "}
                <Link href="/compare/basefyio-vs-firebase">basefyio vs. Firebase</Link> and{" "}
                <Link href="/compare/basefyio-vs-appwrite">basefyio vs. Appwrite</Link>, or browse{" "}
                <Link href="/compare">all comparisons</Link>.
              </p>
            </Prose>
          </Measure>
        </Block>

        <Block title="Frequently asked questions">
          <FaqList faqs={FAQS} />
        </Block>

        <NextStep
          title="Try basefyio on the free plan"
          text="Create a project and get a database, auth, storage and a REST API."
          href={signupUrl}
          label="Start a project"
        />
      </Container>
    </SiteShell>
  );
}
