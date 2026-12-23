/**
 * Pure JSON-LD (schema.org) builders.
 *
 * Each function returns a plain serialisable object. Render it with the
 * `<JsonLd />` component. Keeping these pure (no React, no `headers()`) makes
 * them trivial to compose and unit-test, and lets callers pass the resolved
 * request origin in.
 */
import type { Translator } from "@/i18n/translator";
import { SITE } from "./site";

type Thing = Record<string, unknown>;
/** The words of the brand graph: a translator of "meta.schema". */
type SchemaText = Translator<"meta.schema">;

export function organizationSchema(url: string, t: SchemaText): Thing {
  return {
    "@type": "Organization",
    "@id": `${url}/#organization`,
    name: SITE.name,
    legalName: SITE.legalName,
    // The product's domain is basefyio.com; spelled out so engines do not confuse it with similarly named sites.
    alternateName: ["basefyio.com"],
    url,
    logo: `${url}/logo.svg`,
    // Official profiles found in the repo (SITE.twitter, README). TODO: add LinkedIn,
    // YouTube, Discord etc. once the owner confirms the real URLs; none are invented here.
    sameAs: [
      "https://github.com/talyaglobal/basefyio",
      `https://x.com/${SITE.twitter.replace(/^@/, "")}`,
    ],
    description: t("organization"),
  };
}

export function webSiteSchema(url: string, t: SchemaText): Thing {
  return {
    "@type": "WebSite",
    "@id": `${url}/#website`,
    name: SITE.name,
    url,
    publisher: { "@id": `${url}/#organization` },
    inLanguage: SITE.lang,
    description: t("webSite"),
  };
}

export function softwareApplicationSchema(url: string, t: SchemaText): Thing {
  return {
    "@type": "SoftwareApplication",
    "@id": `${url}/#product`,
    name: SITE.name,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Web",
    url,
    description: t("product"),
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
      description: t("offers"),
    },
    featureList: [
      t("features.database"),
      t("features.restApi"),
      t("features.auth"),
      t("features.storage"),
      "basefyio-js SDK",
      "basefyio CLI",
    ],
    provider: { "@id": `${url}/#organization` },
  };
}

/** Brand graph injected on every page (Organization + WebSite + Product). */
export function siteGraph(url: string, t: SchemaText): Thing {
  return {
    "@context": "https://schema.org",
    "@graph": [
      organizationSchema(url, t),
      webSiteSchema(url, t),
      softwareApplicationSchema(url, t),
    ],
  };
}

export type ArticleSchemaInput = {
  url: string;
  title: string;
  description: string;
  /** ISO date string. */
  datePublished: string;
  /** ISO date string; defaults to datePublished. */
  dateModified?: string;
  authorName: string;
  /** Absolute image URL. */
  image?: string;
  /** Origin, for resolving publisher @id. */
  siteUrl: string;
};

export function articleSchema(input: ArticleSchemaInput): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: input.title,
    description: input.description,
    datePublished: input.datePublished,
    dateModified: input.dateModified ?? input.datePublished,
    author: { "@type": "Person", name: input.authorName },
    publisher: { "@id": `${input.siteUrl}/#organization` },
    mainEntityOfPage: { "@type": "WebPage", "@id": input.url },
    ...(input.image ? { image: input.image } : {}),
    inLanguage: SITE.lang,
  };
}

export type BreadcrumbItem = {
  name: string;
  /** The name in the structured data, where it differs from the visible one (an English head in a translated frame). */
  schemaName?: string;
  url: string;
};

export function breadcrumbSchema(items: BreadcrumbItem[]): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.schemaName ?? item.name,
      item: item.url,
    })),
  };
}

export type FaqItem = { question: string; answer: string };

export function faqSchema(items: FaqItem[]): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

export type DefinedTermInput = {
  name: string;
  description: string;
  url: string;
  /** The name of the glossary. */
  setName: string;
  /** Origin, for the DefinedTermSet @id. */
  siteUrl: string;
};

/** Schema for a single glossary/learn term page. */
export function definedTermSchema(input: DefinedTermInput): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "DefinedTerm",
    name: input.name,
    description: input.description,
    url: input.url,
    inDefinedTermSet: {
      "@type": "DefinedTermSet",
      "@id": `${input.siteUrl}/learn#glossary`,
      name: input.setName,
      url: `${input.siteUrl}/learn`,
    },
  };
}

export type ItemListEntry = { name: string; url: string; description?: string };

/** Used on index pages (blog list, comparison list) for richer SERP results. */
export function itemListSchema(name: string, items: ItemListEntry[]): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      url: item.url,
      ...(item.description ? { description: item.description } : {}),
    })),
  };
}

export type PageArticleInput = {
  url: string;
  headline: string;
  description: string;
  /** ISO date. */
  datePublished: string;
  dateModified: string;
  /** Origin, for resolving the Organization @id. */
  siteUrl: string;
};

/**
 * Article whose author and publisher are the site's Organization (@id from
 * {@link organizationSchema}), for editorial pages written by the company.
 */
export function pageArticleSchema(input: PageArticleInput): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.headline,
    description: input.description,
    datePublished: input.datePublished,
    dateModified: input.dateModified,
    author: { "@id": `${input.siteUrl}/#organization` },
    publisher: { "@id": `${input.siteUrl}/#organization` },
    mainEntityOfPage: { "@type": "WebPage", "@id": input.url },
    image: `${input.siteUrl}${SITE.defaultOgImage}`,
    inLanguage: SITE.lang,
  };
}

/** AboutPage schema pointing at the site's Organization. */
export function aboutPageSchema(url: string, siteUrl: string, name: string): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": `${url}#webpage`,
    url,
    name,
    isPartOf: { "@id": `${siteUrl}/#website` },
    about: { "@id": `${siteUrl}/#organization` },
    inLanguage: SITE.lang,
  };
}

export type CollectionPageInput = {
  url: string;
  name: string;
  description: string;
  siteUrl: string;
  /** ISO date of the last meaningful change. */
  dateModified?: string;
  items: ItemListEntry[];
};

/** CollectionPage for hub/index pages: the page plus the list of items it collects. */
export function collectionPageSchema(input: CollectionPageInput): Thing {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${input.url}#webpage`,
    url: input.url,
    name: input.name,
    description: input.description,
    isPartOf: { "@id": `${input.siteUrl}/#website` },
    publisher: { "@id": `${input.siteUrl}/#organization` },
    inLanguage: SITE.lang,
    ...(input.dateModified ? { dateModified: input.dateModified } : {}),
    mainEntity: {
      "@type": "ItemList",
      itemListElement: input.items.map((item, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: item.name,
        url: item.url,
      })),
    },
  };
}

export type TechArticleInput = PageArticleInput & { about?: string };

/** TechArticle (glossary pages), authored by the site's Organization. */
export function techArticleSchema(input: TechArticleInput): Thing {
  return {
    ...pageArticleSchema(input),
    "@type": "TechArticle",
    ...(input.about ? { about: { "@type": "DefinedTerm", name: input.about } } : {}),
  };
}

export type JobPostingSchemaInput = {
  url: string;
  title: string;
  /** Plain text of the posting (the summary and the sections, Markdown marks removed). */
  description: string;
  /** ISO date-time the posting went live. */
  datePosted: string | null;
  /** ISO date-time applications close; only set when the owner set one. */
  validThrough: string | null;
  employmentType: "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERNSHIP" | null;
  /** The posting's free-text location ("Istanbul, Türkiye"), or null. */
  location: string | null;
  remote: boolean;
  siteUrl: string;
};

const SCHEMA_EMPLOYMENT = {
  FULL_TIME: "FULL_TIME",
  PART_TIME: "PART_TIME",
  CONTRACT: "CONTRACTOR",
  INTERNSHIP: "INTERN",
} as const;

/**
 * JobPosting for one open role. Only call it when the posting has a location or is remote (Google's
 * required fields). Nothing is guessed: no salary, no country, no remote-eligibility region the
 * posting does not state.
 */
export function jobPostingSchema(raw: JobPostingSchemaInput): Thing {
  // The text comes from the careers API. The <JsonLd /> component writes the JSON into a <script> element
  // as is, so "</script>" inside a value would end it: angle brackets are taken out of every string here.
  const t = (v: string) => v.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
  const input = { ...raw, title: t(raw.title), description: t(raw.description), location: raw.location ? t(raw.location) : null };
  return {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: input.title,
    description: input.description,
    ...(input.datePosted ? { datePosted: input.datePosted } : {}),
    ...(input.validThrough ? { validThrough: input.validThrough } : {}),
    ...(input.employmentType ? { employmentType: SCHEMA_EMPLOYMENT[input.employmentType] } : {}),
    hiringOrganization: {
      "@type": "Organization",
      name: "Talya Smart",
      sameAs: input.siteUrl,
    },
    ...(input.location
      ? { jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: input.location } } }
      : {}),
    ...(input.remote ? { jobLocationType: "TELECOMMUTE" } : {}),
    directApply: true,
    url: input.url,
    inLanguage: SITE.lang,
  };
}
