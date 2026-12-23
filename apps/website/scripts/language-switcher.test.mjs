// The header's language button and menu. The components are compiled with the app's own TypeScript and
// rendered to markup; what a browser would do (a click) is called on the element tree.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(APP, "package.json"));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

/** Loads a source file of the app; `stubs` replaces imports by the name they are written with. */
function loader(stubs) {
  const cache = new Map();
  const find = (base) => [base, `${base}.tsx`, `${base}.ts`].find((file) => /\.tsx?$/.test(file) && existsSync(file));
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const own = (name) => {
      if (name in stubs) return stubs[name];
      if (name.endsWith(".css")) return new Proxy({}, { get: (_, key) => String(key) });
      if (name.startsWith("@/")) return load(find(path.join(APP, "src", name.slice(2))));
      if (name.startsWith(".")) return load(find(path.resolve(path.dirname(file), name)));
      return require(name);
    };
    new Function("require", "module", "exports", outputText)(own, module, module.exports);
    return module.exports;
  }
  return (relative) => load(path.join(APP, "src", relative));
}

let pathname = "/";
const load = loader({ "next/navigation": { usePathname: () => pathname } });
const { LanguageSwitcher, LanguageList, shortLanguageCode, useLanguageHref } = load("components/site/language-switcher.tsx");
const { languageOption } = load("components/site/language-option.ts");

const CODES = ["en", "tr", "es", "pt-BR", "fr", "de", "ru", "zh-Hans", "ja", "ko", "hi", "id"];
const OPTIONS = CODES.map(languageOption);

test("the short code is the first part of the tag", () => {
  assert.deepEqual(CODES.map(shortLanguageCode), ["EN", "TR", "ES", "PT", "FR", "DE", "RU", "ZH", "JA", "KO", "HI", "ID"]);
});

test("the closed header button shows the code, is named after the language and draws no other name", () => {
  const html = renderToStaticMarkup(
    React.createElement(LanguageSwitcher, { compact: true, current: languageOption("tr"), options: OPTIONS, label: "Language", menuLabel: "Choose a language" }),
  );
  // A list of links that opens is a disclosure, not a menu: no popup role is announced.
  assert.match(html, /<button[^>]*aria-controls="[^"]+"/);
  assert.doesNotMatch(html, /aria-haspopup/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-label="Language: Türkçe"/);
  assert.match(html, />TR<\/span><\/button>/);
  assert.doesNotMatch(html, /<a |Русский|日本語|>Türkçe</);
});

/** The links of the menu as they would be on the page at `at`, opened with `search` in the address. */
function hrefs(at, search = "") {
  pathname = at;
  globalThis.window = { location: { search } };
  function Menu() {
    return React.createElement(LanguageList, { options: OPTIONS, current: "en", hrefFor: useLanguageHref(), itemClassName: "" });
  }
  try {
    const html = renderToStaticMarkup(React.createElement(Menu));
    return Object.fromEntries([...html.matchAll(/<a href="([^"]*)" hrefLang="([^"]*)"/g)].map((m) => [m[2], m[1]]));
  } finally {
    delete globalThis.window;
  }
}

const PREFIXES = { en: "", tr: "/tr", es: "/es", "pt-BR": "/pt", fr: "/fr", de: "/de", ru: "/ru", "zh-Hans": "/zh", ja: "/ja", ko: "/ko", hi: "/hi", id: "/id" };
const { localePrefix } = load("lib/i18n/href.ts");

test("each language leads to the same page: a nested path, the docs host, the home page", () => {
  for (const code of CODES) assert.equal(localePrefix(code), PREFIXES[code], code);
  // A nested page, read in German: the prefix of the address is replaced, the query is kept.
  const nested = hrefs("/de/compare/row-level-security", "?ref=a");
  // On docs.<apex> the address bar carries no "/docs".
  const docs = hrefs("/auth");
  const home = hrefs("/");
  assert.equal(Object.keys(nested).length, CODES.length);
  for (const code of CODES) {
    assert.equal(nested[code], `${localePrefix(code)}/compare/row-level-security?ref=a`, code);
    assert.equal(docs[code], `${localePrefix(code)}/auth`, code);
    assert.equal(home[code], localePrefix(code) || "/", code);
  }
});

const anchors = (node) => {
  if (Array.isArray(node)) return node.flatMap(anchors);
  if (!node || typeof node !== "object") return [];
  return node.type === "a" ? [node] : anchors(node.props?.children);
};

test("a click writes the language cookie for every basefyio host", () => {
  const list = LanguageList({ options: OPTIONS, current: "en", hrefFor: (code) => `/${code}`, itemClassName: "" });
  const turkish = anchors(list).find((a) => a.props.lang === "tr");
  globalThis.window = { location: { hostname: "docs.basefyio.com", protocol: "https:" } };
  globalThis.document = { cookie: "" };
  try {
    turkish.props.onClick();
    assert.match(globalThis.document.cookie, /^bf_locale=tr;/);
    assert.match(globalThis.document.cookie, /Domain=\.?basefyio\.com/i);
    assert.match(globalThis.document.cookie, /Secure/i);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

/** The site header with `enabled` switched on: its markup and what the mobile menu was given. */
async function header(enabled) {
  let menu;
  const passthrough = ({ children }) => React.createElement(React.Fragment, null, children);
  const site = loader({
    "next/navigation": { usePathname: () => "/" },
    "next-intl/server": { getLocale: async () => "en", getTranslations: async (ns) => (key) => `${ns}.${key}` },
    "@/lib/i18n/server": { getSiteLocale: async () => ({ locale: "en", enabled }) },
    "./shell-data": { getShellRelease: async () => null, getShellStatus: async () => null, isSignedIn: async () => false },
    "./desktop-nav": { DesktopNav: () => null },
    "./mobile-menu": { MobileMenu: (props) => ((menu = props), null) },
    "./header-frame": { HeaderFrame: passthrough },
    "./nav-link": { NavLink: ({ href, children }) => React.createElement("a", { "data-to": href }, children) },
    "@/ui/typed-logo": { TypedLogo: () => null },
  });
  const { SiteHeader } = site("components/site/site-header.tsx");
  const html = renderToStaticMarkup(await SiteHeader({}));
  return { html, menu };
}

test("the header has no language control while one language is switched on", async () => {
  const one = await header(["en"]);
  assert.doesNotMatch(one.html, /language\.label/);
  assert.equal("languages" in one.menu, false);
});

test("with several languages the button stands after Docs and before the divider, and the mobile menu gets them", async () => {
  const { html, menu } = await header(["en", "tr"]);
  assert.match(html, /aria-label="language\.label: English"/);
  const docs = html.indexOf(menu.sections.find((s) => s.item?.href.endsWith("/docs")).item.href + '"');
  const button = html.indexOf('aria-label="language.label');
  const divider = html.indexOf("w-px");
  assert.ok(docs !== -1 && docs < button && button < divider, `${docs} ${button} ${divider}`);
  assert.deepEqual(menu.languages.options.map((o) => o.code), ["en", "tr"]);
});
