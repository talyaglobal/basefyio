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
import { getAllPosts } from "@/lib/content/blog";
import { COMPARISONS } from "@/lib/content/comparisons";
import { USE_CASES } from "@/lib/content/use-cases";
import { GUIDES } from "@/lib/content/guides";
import { GLOSSARY } from "@/lib/content/glossary";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { ENTERPRISE, LAUNCH, PLAN, PLAN_DATA } from "@/lib/content/plan-facts";
import { DOCS_PAGES } from "@/lib/docs/tree";
import { docsUrl } from "@/lib/public-hosts";
import { SELF_HOST_COMMAND } from "@/components/site/nav";

/**
 * Build the dynamic content sections that surface every blog post, comparison,
 * use case, integration, and glossary term to AI answer engines via
 * `/llms.txt` and `/llms-full.txt`. Without this, the GEO profile would only
 * point at the docs, hiding the bulk of the site from engines like ChatGPT and
 * Perplexity that fetch the manifest first.
 */
function contentSections(t: Translator<"home">): NonNullable<GeoProfile["sections"]> {
  const sections: NonNullable<GeoProfile["sections"]> = [];

  const posts = getAllPosts();
  if (posts.length > 0) {
    sections.push({
      title: t("profile.sections.blog.title"),
      description: t("profile.sections.blog.description"),
      links: [
        { title: t("profile.sections.blog.indexTitle"), url: "/blog", note: t("profile.sections.blog.indexNote") },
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
      title: t("profile.sections.comparisons.title"),
      description: t("profile.sections.comparisons.description"),
      links: [
        { title: t("profile.sections.comparisons.indexTitle"), url: "/compare", note: t("profile.sections.comparisons.indexNote") },
        ...COMPARISONS.map((c) => ({
          title: t("profile.sections.comparisons.entry", { competitor: c.competitor }),
          url: `/compare/${c.slug}`,
          note: c.description,
        })),
      ],
    });
  }

  if (USE_CASES.length > 0) {
    sections.push({
      title: t("profile.sections.useCases.title"),
      description: t("profile.sections.useCases.description"),
      links: [
        { title: t("profile.sections.useCases.indexTitle"), url: "/use-cases", note: t("profile.sections.useCases.indexNote") },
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
      title: t("profile.sections.integrations.title"),
      description: t("profile.sections.integrations.description"),
      links: [
        { title: t("profile.sections.integrations.indexTitle"), url: "/integrations", note: t("profile.sections.integrations.indexNote") },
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
      title: t("profile.sections.learn.title"),
      description: t("profile.sections.learn.description"),
      links: [
        { title: t("profile.sections.learn.indexTitle"), url: "/learn", note: t("profile.sections.learn.indexNote") },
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

/** US dollars as the plan facts print them. */
const usd = (amount: number) => `$${amount.toLocaleString("en-US")}`;

/**
 * Build the profile against a resolved site origin (no trailing slash), in the language of `t`, a
 * translator of "home". The FAQ on the home page takes the request's; llms.txt takes English.
 */
export function createGeoProfile(siteUrl: string, t: Translator<"home">): GeoProfile {
  const url = siteUrl.replace(/\/$/, "");
  const { free, pro } = PLAN_DATA.plans;
  const p = (key: Parameters<Translator<"home.profile">>[0]) => t(`profile.${key}`);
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
        description: t("profile.sections.documentation.description", { extension: ".md", homeFile: "index.md" }),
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
      ...contentSections(t),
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
        answer: t("faq.items.isFree.answer", { price: PLAN.free.price, projects: free.maxProjects, databaseGb: free.databaseGb }),
      },
      {
        question: t("faq.items.cost.question"),
        answer: t("faq.items.cost.answer", {
          freePrice: PLAN.free.price,
          freeProjects: free.maxProjects,
          freeDatabaseGb: free.databaseGb,
          freeStorageGb: free.fileStorageGb,
          proPrice: PLAN.pro.price,
          proRegularPrice: LAUNCH.proRegular,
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
          freePrice: PLAN.free.price,
          proPrice: PLAN.pro.price,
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
          { name: p("howto.steps.install.name"), text: t("profile.howto.steps.install.text", { cliInstall: CLI_INSTALL }) },
          {
            name: p("howto.steps.signIn.name"),
            text: t("profile.howto.steps.signIn.text", { login: "basefyio login", loginSelfHosted: "basefyio login --api-url" }),
            url: "/docs/self-hosting",
          },
          { name: p("howto.steps.createProject.name"), text: p("howto.steps.createProject.text"), url: "/docs" },
          { name: p("howto.steps.connect.name"), text: p("howto.steps.connect.text"), url: "/docs/sdk" },
        ],
      },
    ],
    notes: [p("notes.category"), t("profile.notes.full", { path: "/llms-full.txt" })],
  };
}
