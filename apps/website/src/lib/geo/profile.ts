/**
 * basefyio's GEO (Generative Engine Optimization) profile — the single source
 * of truth that feeds `/llms.txt`, `/llms-full.txt`, the FAQ section + schema,
 * and the JSON-LD product graph. Built from `@basefyio/geo`.
 *
 * Write every `summary`/`answer`/`fact` so it stands alone: an answer engine
 * may quote one line of this with no surrounding context.
 */
import type { GeoProfile } from "@basefyio/geo";
import type { Translator } from "@/i18n/translator";
import { englishTranslator } from "@/i18n/english-translator";
import { getAllPosts } from "@/lib/content/blog";
import { COMPARISONS } from "@/lib/content/comparisons";
import { USE_CASES } from "@/lib/content/use-cases";
import { GUIDES } from "@/lib/content/guides";
import { GLOSSARY } from "@/lib/content/glossary";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { ENTERPRISE, LAUNCH, PLAN_DATA } from "@/lib/content/plan-facts";
import { DOCS_PAGES } from "@/lib/docs/tree";
import { formatUsd } from "@/lib/i18n/numbers";
import { docsUrl } from "@/lib/public-hosts";
import { SELF_HOST_COMMAND } from "@/components/site/nav";

/**
 * Build the dynamic content sections that surface every blog post, comparison,
 * use case, integration, and glossary term to AI answer engines via
 * `/llms.txt` and `/llms-full.txt`. Without this, the GEO profile would only
 * point at the docs, hiding the bulk of the site from engines like ChatGPT and
 * Perplexity that fetch the manifest first.
 */
function contentSections(llms: Translator<"llms">): NonNullable<GeoProfile["sections"]> {
  const sections: NonNullable<GeoProfile["sections"]> = [];

  const posts = getAllPosts();
  if (posts.length > 0) {
    sections.push({
      title: llms("sections.blog.title"),
      description: llms("sections.blog.description"),
      links: [
        { title: llms("sections.blog.indexTitle"), url: "/blog", note: llms("sections.blog.indexNote") },
        ...posts.map((p) => ({
          title: p.title,
          url: `/blog/${p.slug}`,
          note: p.description,
        })),
      ],
    });
  }

  if (COMPARISONS.length > 0) {
    sections.push({
      title: llms("sections.comparisons.title"),
      description: llms("sections.comparisons.description"),
      links: [
        { title: llms("sections.comparisons.indexTitle"), url: "/compare", note: llms("sections.comparisons.indexNote") },
        ...COMPARISONS.map((c) => ({
          title: llms("sections.comparisons.entry", { competitor: c.competitor }),
          url: `/compare/${c.slug}`,
          note: c.description,
        })),
      ],
    });
  }

  if (USE_CASES.length > 0) {
    sections.push({
      title: llms("sections.useCases.title"),
      description: llms("sections.useCases.description"),
      links: [
        { title: llms("sections.useCases.indexTitle"), url: "/use-cases", note: llms("sections.useCases.indexNote") },
        ...USE_CASES.map((u) => ({
          title: u.title,
          url: `/use-cases/${u.slug}`,
          note: u.description,
        })),
      ],
    });
  }

  if (INTEGRATIONS.length > 0) {
    sections.push({
      title: llms("sections.integrations.title"),
      description: llms("sections.integrations.description"),
      links: [
        { title: llms("sections.integrations.indexTitle"), url: "/integrations", note: llms("sections.integrations.indexNote") },
        ...INTEGRATIONS.map((i) => ({
          title: i.title,
          url: `/integrations/${i.slug}`,
          note: i.description,
        })),
      ],
    });
  }

  if (GLOSSARY.length > 0) {
    sections.push({
      title: llms("sections.learn.title"),
      description: llms("sections.learn.description"),
      links: [
        { title: llms("sections.learn.indexTitle"), url: "/learn", note: llms("sections.learn.indexNote") },
        ...GLOSSARY.map((g) => ({
          title: g.aka ? `${g.term} (${g.aka})` : g.term,
          url: `/learn/${g.slug}`,
          note: g.definition,
        })),
      ],
    });
  }

  return sections;
}

/** The commands the answers name: shell input is not translated. */
const SDK_INSTALL = "npm install basefyio-js";
const CLI_INSTALL = "npm install -g basefyio-cli";

/**
 * Build the profile against a resolved site origin (no trailing slash). The questions and answers
 * are in `locale`, the language of `t`, a translator of "home": the home page passes the request's, llms.txt
 * English. Everything else is read by llms.txt and llms-full.txt only and comes from the
 * source-only "llms" catalog, which is never translated.
 */
export function createGeoProfile(siteUrl: string, t: Translator<"home">, locale: string): GeoProfile {
  const usd = (amount: number) => formatUsd(amount, locale);
  const url = siteUrl.replace(/\/$/, "");
  const { free, pro } = PLAN_DATA.plans;
  const llms = englishTranslator("llms");
  const p = (key: Parameters<Translator<"llms">>[0]) => llms(key);
  const feature = (["database", "restApi", "auth", "storage", "sdk", "cli", "selfHosted"] as const);
  const facts = (["category", "database", "auth", "storage", "api", "clients", "hosting", "pricing"] as const);
  const question = (id: "whatIs" | "database" | "auth" | "migrate" | "run" | "quality" | "startups" | "tracking") => ({
    question: t(`faq.items.${id}.question`),
    answer: t(`faq.items.${id}.answer`),
  });
  return {
    name: "basefyio",
    url,
    legalName: "basefyio",
    lang: "en",
    logo: "/logo.svg",
    summary: p("summary"),
    description: p("description"),
    offer: {
      price: "0",
      priceCurrency: "USD",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web",
      description: p("offer.description"),
      featureList: feature.map((id) => p(`offer.features.${id}`)),
    },
    facts: facts.map((id) => ({ label: p(`facts.${id}.label`), value: p(`facts.${id}.value`) })),
    sections: [
      {
        title: p("sections.documentation.title"),
        description: llms("sections.documentation.description", { extension: ".md", homeFile: "index.md" }),
        links: DOCS_PAGES.map((page) => ({ title: `${page.group}: ${page.heading}`, url: docsUrl(page.href), note: page.description })),
      },
      {
        title: p("sections.company.title"),
        links: [
          {
            title: p("sections.company.startupsTitle"),
            url: "/guides/best-backend-database-for-startups",
            note: p("sections.company.startupsNote"),
          },
          { title: p("sections.company.guidesTitle"), url: "/guides", note: p("sections.company.guidesNote") },
          ...GUIDES.map((g) => ({ title: g.title, url: `/guides/${g.slug}`, note: g.description })),
          { title: p("sections.company.aboutTitle"), url: "/about", note: p("sections.company.aboutNote") },
          { title: p("sections.company.careersTitle"), url: "/careers", note: p("sections.company.careersNote") },
        ],
      },
      ...contentSections(llms),
      {
        title: p("sections.product.title"),
        links: [
          { title: p("sections.product.homeTitle"), url: "/", note: p("sections.product.homeNote") },
          { title: p("sections.product.pricingTitle"), url: "/pricing", note: p("sections.product.pricingNote") },
        ],
      },
    ],
    faqs: [
      question("whatIs"),
      {
        question: t("faq.items.getStarted.question"),
        answer: t("faq.items.getStarted.answer", { sdkInstall: SDK_INSTALL, cliInstall: CLI_INSTALL }),
      },
      {
        question: t("faq.items.isFree.question"),
        answer: t("faq.items.isFree.answer", { price: usd(free.priceUsdPerMonth), projects: free.maxProjects, databaseGb: free.databaseGb }),
      },
      {
        question: t("faq.items.cost.question"),
        answer: t("faq.items.cost.answer", {
          freePrice: usd(free.priceUsdPerMonth),
          freeProjects: free.maxProjects,
          freeDatabaseGb: free.databaseGb,
          freeStorageGb: free.fileStorageGb,
          proPrice: usd(pro.priceUsdPerMonth),
          proRegularPrice: usd(LAUNCH.proRegularUsd),
          proProjects: pro.maxProjects,
          proDatabaseGb: pro.databaseGb,
          proStorageGb: pro.fileStorageGb,
          enterprisePrice: usd(ENTERPRISE.fromUsd),
          enterpriseRegularPrice: usd(ENTERPRISE.regularFromUsd),
        }),
      },
      question("migrate"),
      question("database"),
      question("auth"),
      {
        question: t("faq.items.selfHost.question"),
        answer: t("faq.items.selfHost.answer", { installScript: SELF_HOST_COMMAND }),
      },
      question("run"),
      question("quality"),
      question("startups"),
      {
        question: t("faq.items.smallBusiness.question"),
        answer: t("faq.items.smallBusiness.answer", {
          freePrice: usd(free.priceUsdPerMonth),
          proPrice: usd(pro.priceUsdPerMonth),
          proProjects: pro.maxProjects,
          proDatabaseGb: pro.databaseGb,
        }),
      },
      question("tracking"),
    ],
    howtos: [
      {
        name: p("howto.name"),
        description: p("howto.description"),
        steps: [
          { name: p("howto.steps.install.name"), text: llms("howto.steps.install.text", { cliInstall: CLI_INSTALL }) },
          {
            name: p("howto.steps.signIn.name"),
            text: llms("howto.steps.signIn.text", { login: "basefyio login", loginSelfHosted: "basefyio login --api-url" }),
            url: "/docs/self-hosting",
          },
          { name: p("howto.steps.createProject.name"), text: p("howto.steps.createProject.text"), url: "/docs" },
          { name: p("howto.steps.connect.name"), text: p("howto.steps.connect.text"), url: "/docs/sdk" },
        ],
      },
    ],
    notes: [p("notes.category"), llms("notes.full", { path: "/llms-full.txt" })],
  };
}
