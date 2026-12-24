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
const { LanguageSwitcher, LanguageList, shortLanguageCode, useLanguageAction } = load("components/site/language-switcher.tsx");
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

/** Prefixed mode: the links of the menu as they would be on the page at `at`, opened with `search` in the address. */
function hrefs(at, search = "") {
  pathname = at;
  globalThis.window = { location: { search } };
  function Menu() {
    return React.createElement(LanguageList, { options: OPTIONS, current: "en", action: useLanguageAction("prefixed"), itemClassName: "" });
  }
  try {
    const html = renderToStaticMarkup(React.createElement(Menu));
    return Object.fromEntries([...html.matchAll(/<a lang="([^"]*)"[^>]* href="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  } finally {
    delete globalThis.window;
  }
}

const PREFIXES = { en: "", tr: "/tr", es: "/es", "pt-BR": "/pt", fr: "/fr", de: "/de", ru: "/ru", "zh-Hans": "/zh", ja: "/ja", ko: "/ko", hi: "/hi", id: "/id" };
const { localePrefix } = load("lib/i18n/href.ts");

test("prefixed: each language leads to the same page: a nested path, the docs host, the home page", () => {
  for (const code of CODES) assert.equal(localePrefix(code, "prefixed"), PREFIXES[code], code);
  // A nested page, read in German: the prefix of the address is replaced, the query is kept.
  const nested = hrefs("/de/compare/row-level-security", "?ref=a");
  // On docs.<apex> the address bar carries no "/docs".
  const docs = hrefs("/auth");
  const home = hrefs("/");
  assert.equal(Object.keys(nested).length, CODES.length);
  for (const code of CODES) {
    assert.equal(nested[code], `${localePrefix(code, "prefixed")}/compare/row-level-security?ref=a`, code);
    assert.equal(docs[code], `${localePrefix(code, "prefixed")}/auth`, code);
    assert.equal(home[code], localePrefix(code, "prefixed") || "/", code);
  }
});

const items = (node) => {
  if (Array.isArray(node)) return node.flatMap(items);
  if (!node || typeof node !== "object") return [];
  return node.type === "a" || node.type === "button" ? [node] : items(node.props?.children);
};

/** Clicks the option of `code` on the page at `at`; answers the cookie and what was asked of the address bar. */
function choose(code, { at = "/", mode, current = "en", cookiesBlocked = false } = {}) {
  pathname = at;
  const calls = [];
  const location = { hostname: "docs.basefyio.com", protocol: "https:", search: "", hash: "#limits", reload: () => calls.push("reload"), assign: (to) => calls.push(`assign ${to}`) };
  globalThis.window = { location };
  globalThis.document = cookiesBlocked ? { set cookie(_) { throw new Error("blocked"); } } : { cookie: "" };
  let list;
  function Menu() {
    list = LanguageList({ options: OPTIONS, current, action: useLanguageAction(mode), itemClassName: "" });
    return null;
  }
  try {
    renderToStaticMarkup(React.createElement(Menu));
    const item = items(list).find((i) => i.props.lang === code);
    item.props.onClick();
    return { item, calls, cookie: cookiesBlocked ? null : globalThis.document.cookie };
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
}

test("a choice writes the language cookie for every basefyio host, in both modes", () => {
  for (const mode of ["plain", "prefixed"]) {
    const { cookie } = choose("tr", { mode });
    assert.match(cookie, /^bf_locale=tr;/, mode);
    assert.match(cookie, /Domain=\.?basefyio\.com/i, mode);
    assert.match(cookie, /Secure/i, mode);
  }
});

test("prefixed: the option is a link, and the click leaves the navigation to it", () => {
  const { item, calls } = choose("tr", { mode: "prefixed", at: "/pricing" });
  assert.equal(item.type, "a");
  assert.equal(item.props.href, "/tr/pricing");
  assert.deepEqual(calls, []);
});

test("plain, the site's mode: a choice loads the current address again", () => {
  assert.equal(load("lib/i18n/href.ts").ADDRESS_MODE, "plain");
  const { item, calls } = choose("tr", { at: "/pricing" });
  assert.equal(item.type, "button");
  assert.equal(item.props.type, "button");
  assert.equal("href" in item.props, false);
  assert.deepEqual(calls, ["reload"]);
});

test("plain: choosing the language already shown makes it an explicit choice", () => {
  const { item, cookie, calls } = choose("tr", { current: "tr" });
  assert.equal(item.props["aria-current"], "true");
  assert.match(cookie, /^bf_locale=tr;/);
  assert.deepEqual(calls, ["reload"]);
});

test("plain: a page that exists in one language leads to the home page", () => {
  assert.deepEqual(choose("tr", { at: "/kvkk" }).calls, ["assign /"]);
});

test("plain: blocked cookies do not break the menu", () => {
  assert.deepEqual(choose("tr", { cookiesBlocked: true }).calls, ["reload"]);
});

test("every option is marked with its language, and only the current one as current", () => {
  for (const action of [{ choose() {} }, { hrefFor: (code) => `/${code}` }]) {
    const options = items(LanguageList({ options: OPTIONS, current: "tr", action, itemClassName: "" }));
    assert.deepEqual(options.map((o) => o.props.lang), CODES);
    assert.deepEqual(options.filter((o) => o.props["aria-current"]).map((o) => o.props.lang), ["tr"]);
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
