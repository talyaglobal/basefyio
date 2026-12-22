import { test } from "node:test";
import assert from "node:assert/strict";
import { pageAddresses } from "./alternates.ts";
import { localizeAbsoluteUrl, localizeHref } from "./href.ts";
import { englishFallback, mergeMessages } from "./messages.ts";
import { localizeSchema } from "./schema.ts";
import { sitemapLanguages } from "./sitemap.ts";
import { contentOf, hasTranslation, type ContentKind } from "./translations.ts";

process.env.NEXT_PUBLIC_SITE_URL = "https://basefyio.com";
const EN = ["en"];
const MANY = ["en", "tr", "de", "ar"];
const all = () => true;

test("localizeHref: English changes nothing", () => {
  for (const h of ["/", "/pricing#x", "https://docs.basefyio.com/auth", "#a", "?b", "mailto:a@b.c"]) assert.equal(localizeHref(h, "en"), h);
});

test("localizeHref: internal paths and our own hosts get the prefix, nothing else does", () => {
  const rows: Array<[string, string]> = [
    ["/", "/tr"], ["/#faq", "/tr#faq"], ["/pricing", "/tr/pricing"], ["/pricing?a=1#limits", "/tr/pricing?a=1#limits"],
    // On the docs host "/api" is the REST API reference page.
    ["/api", "/tr/api"], ["/api#filters", "/tr/api#filters"],
    ["https://basefyio.com", "https://basefyio.com/tr"], ["https://basefyio.com/", "https://basefyio.com/tr"],
    ["https://basefyio.com/pricing", "https://basefyio.com/tr/pricing"],
    ["https://docs.basefyio.com/", "https://docs.basefyio.com/tr"], ["https://docs.basefyio.com/api#x", "https://docs.basefyio.com/tr/api#x"],
    ["https://status.basefyio.com/", "https://status.basefyio.com/tr"],
  ];
  for (const [href, want] of rows) assert.equal(localizeHref(href, "tr"), want, href);
  assert.equal(localizeHref("/pricing", "pt-BR"), "/pt/pricing");
  const untouched = [
    "#top", "?month=2026-11", "mailto:a@b.c", "//cdn.example/x", "/api/version", "/feed.xml", "/llms.txt", "/auth.md", "/logo.svg?v=1", "/_next/static/x",
    "/kvkk", "/design", "/tr/pricing", "/de", "/en/pricing",
    "https://app.basefyio.com/login", "https://api.basefyio.com/x", "https://github.com/talyaglobal/basefyio",
    "https://basefyio.com.evil.test/pricing", "https://basefyio.com/llms.txt", "https://basefyio.com/kvkk", "https://basefyio.com/tr/pricing",
  ];
  for (const href of untouched) assert.equal(localizeHref(href, "tr"), href, href);
});

test("pageAddresses: nothing but the canonical while English is alone", () => {
  assert.deepEqual(pageAddresses({ url: "https://basefyio.com/pricing", path: "/pricing", locale: "en", enabled: EN }), {
    canonical: "https://basefyio.com/pricing", contentLocale: "en",
  });
});

test("pageAddresses: a self canonical, every enabled language and x-default", () => {
  const languages = {
    en: "https://basefyio.com/pricing", tr: "https://basefyio.com/tr/pricing", de: "https://basefyio.com/de/pricing", ar: "https://basefyio.com/ar/pricing",
    "x-default": "https://basefyio.com/pricing",
  };
  for (const locale of ["en", "tr"] as const) {
    assert.deepEqual(pageAddresses({ url: "https://basefyio.com/pricing", path: "/pricing", locale, enabled: MANY }), { canonical: languages[locale], languages, contentLocale: locale });
  }
  // The pseudo-locale (development) has no address, so it is never listed.
  assert.deepEqual(pageAddresses({ url: "https://basefyio.com/", path: "/", locale: "en-XA", enabled: ["en", "en-XA"] }), { canonical: "https://basefyio.com/", contentLocale: "en-XA" });
});

test("a page without a translation points at the English one and has no hreflang", () => {
  const url = "https://basefyio.com/blog/x";
  for (const locale of ["en", "tr"]) assert.deepEqual(pageAddresses({ url, path: "/blog/x", locale, enabled: MANY }), { canonical: url, contentLocale: "en" });
  assert.deepEqual(pageAddresses({ url: "https://basefyio.com/kvkk", path: "/kvkk", locale: "en", enabled: MANY }), { canonical: "https://basefyio.com/kvkk", contentLocale: "en" });
  // Translated into one of the languages: only those that have it are listed.
  const has = (_k: string, _s: string, l: string) => l === "en" || l === "tr";
  assert.deepEqual(pageAddresses({ url, path: "/blog/x", locale: "tr", enabled: MANY, has }).languages, { en: url, tr: "https://basefyio.com/tr/blog/x", "x-default": url });
  assert.deepEqual(pageAddresses({ url, path: "/blog/x", locale: "de", enabled: MANY, has }), { canonical: url, contentLocale: "en" });
});

const ENGLISH_BODIES: Array<[string, ContentKind, string]> = [
  ["/docs", "docs", "index"],
  ["/docs/auth", "docs", "auth"],
  ["/blog/x", "blog", "x"],
  ["/changelog/v5", "changelog", "v5"],
  ["/compare/x", "compare", "x"],
  ["/guides/x", "guides", "x"],
  ["/guides/best-backend-database-for-startups", "guides", "best-backend-database-for-startups"],
  ["/learn/x", "learn", "x"],
  ["/integrations/x", "integrations", "x"],
  ["/use-cases/x", "use-cases", "x"],
  ["/careers/x", "careers", "x"],
  ["/careers/x/apply", "careers", "x"],
  ["/privacy", "legal", "privacy"],
  ["/terms", "legal", "terms"],
  ["/subprocessors", "legal", "subprocessors"],
  ["/careers/privacy", "legal", "careers-privacy"],
];

test("pages with an English-only body are recognised by their path", () => {
  for (const [path, kind, slug] of ENGLISH_BODIES) {
    assert.deepEqual(contentOf(path), { kind, slug }, path);
    assert.equal(hasTranslation(kind, slug, "en"), true, path);
    assert.equal(hasTranslation(kind, slug, "tr"), false, path);
  }
  const followCatalogs = ["/", "/pricing", "/about", "/enterprise", "/status", "/blog", "/changelog", "/compare", "/guides", "/learn", "/integrations", "/use-cases", "/careers", "/constructor"];
  for (const p of followCatalogs) assert.equal(contentOf(p), null, p);
});

test("an English-only body claims no other language, in the head or in the sitemap", () => {
  for (const [path] of ENGLISH_BODIES.filter(([p]) => !p.startsWith("/docs"))) {
    const url = `https://basefyio.com${path}`;
    assert.deepEqual(pageAddresses({ url, path, locale: "tr", enabled: MANY }), { canonical: url, contentLocale: "en" }, path);
    assert.deepEqual(sitemapLanguages({ url }, MANY), [{ url }], path);
  }
});

test("sitemap: one entry per language, all naming each other; unchanged with English alone", () => {
  const entry = { url: "https://basefyio.com", priority: 1 };
  assert.deepEqual(sitemapLanguages(entry, EN), [entry]);
  const out = sitemapLanguages(entry, ["en", "tr"]);
  assert.deepEqual(out.map((e) => e.url), ["https://basefyio.com", "https://basefyio.com/tr"]);
  for (const e of out) assert.deepEqual(e.alternates?.languages, { en: "https://basefyio.com", tr: "https://basefyio.com/tr", "x-default": "https://basefyio.com" });
  for (const url of ["https://basefyio.com/feed.xml", "https://basefyio.com/kvkk", "https://basefyio.com/blog/x", "https://docs.basefyio.com/auth"]) {
    assert.deepEqual(sitemapLanguages({ url }, MANY), [{ url }], url);
  }
  assert.deepEqual(sitemapLanguages({ url: "https://docs.basefyio.com/auth" }, ["en", "tr"], all).map((e) => e.url), ["https://docs.basefyio.com/auth", "https://docs.basefyio.com/tr/auth"]);
  assert.equal(sitemapLanguages({ url: "https://status.basefyio.com/" }, ["en", "tr"])[1].url, "https://status.basefyio.com/tr");
});

test("structured data: page addresses and inLanguage follow the page, the brand does not", () => {
  const base = "https://basefyio.com";
  const page = { "@type": "CollectionPage", "@id": `${base}/learn#webpage`, url: `${base}/learn`, inLanguage: "en", isPartOf: { "@id": `${base}/#website` }, items: [{ "@type": "ListItem", item: `${base}/` }, { "@type": "ListItem", url: `${base}/blog/x` }] };
  assert.deepEqual(localizeSchema(page, "tr", base), {
    "@type": "CollectionPage", "@id": `${base}/tr/learn#webpage`, url: `${base}/tr/learn`, inLanguage: "tr", isPartOf: { "@id": `${base}/#website` }, items: [{ "@type": "ListItem", item: `${base}/tr` }, { "@type": "ListItem", url: `${base}/blog/x` }],
  });
  const brand = { "@type": "Organization", "@id": `${base}/#organization`, url: base, logo: `${base}/logo.svg` };
  assert.deepEqual(localizeSchema(brand, "tr", base), brand);
  const post = { "@type": "BlogPosting", inLanguage: "en", mainEntityOfPage: { "@type": "WebPage", "@id": `${base}/blog/x` } };
  assert.deepEqual(localizeSchema(post, "tr", base), post);
});

test("localizeAbsoluteUrl keeps the local docs path", () => {
  assert.equal(localizeAbsoluteUrl("http://localhost:3002/docs/auth", "tr"), "http://localhost:3002/tr/docs/auth");
});

test("messages: English under every translation, never a key", () => {
  const en = { a: { b: "B", c: "C {n}" }, d: "D" };
  assert.deepEqual(mergeMessages(en, { a: { b: "Be", c: "" }, d: { x: "wrong shape" } }), { a: { b: "Be", c: "C {n}" }, d: "D" });
  assert.deepEqual(mergeMessages(en, undefined), en);
  assert.equal(englishFallback(en, "a.b"), "B");
  assert.equal(englishFallback(en, "a.c"), "");
  assert.equal(englishFallback(en, "a.zzz.y"), "");
});
