# i18n guards

Automated checks that keep the interface translatable. English is the source language. Translations live only in catalogs, `apps/{admin-ui,website}/messages/<locale>/<namespace>.json`; the language list, negotiation, glossary and style guides live in `packages/i18n`.

## What runs

| Command | What it does | CI job |
| --- | --- | --- |
| `node scripts/i18n-lint.mjs` | Counts hardcoded user-visible text. In an armed bucket the number only goes down. | Admin UI — typecheck |
| `node scripts/i18n-verify.mjs --structure-only` | Compares every translation with the English catalog. | Design guards |
| `node packages/i18n/scripts/build-zones.mjs --check-locales` | The time zone table matches its inputs. | Design guards |
| `node scripts/i18n/pseudo.mjs` | Builds the `en-XA` pseudo-locale from the English catalogs. | not run |
| `node scripts/i18n-sweep.mjs` in `apps/website` | Opens every page of the site in `en-XA` and lists what is still in plain English. | not run |

Tests: `node --test scripts/i18n-lint.test.mjs scripts/i18n-verify.test.mjs scripts/i18n/pseudo.test.mjs packages/i18n/test/i18n.test.mjs`, and `npm test` in `apps/website`.

## Hardcoded text: `i18n-lint`

It needs the `typescript` package of an app (`npm ci` in `apps/admin-ui`): without a parser, JSX text cannot be told from generics and comparisons. Everything else is plain Node 20.

It reports, in `apps/admin-ui/{app,components,lib,contexts}` and `apps/website/src`:

- `jsx-text`: text between tags.
- `jsx-expression`: strings an expression in JSX can evaluate to (`{busy ? 'Saving…' : 'Save'}`). Conditions and call arguments are not results.
- `attribute`: `aria-label`, `alt` and the text fields: `label`, `title`, `description`, `placeholder`, `text`, `message`, `heading`, `confirmText`, `confirmLabel`, `cancelText`, `cancelLabel`, `summary`, `desc`, `hint`, `caption`, `note`, `tooltip`, `helperText`, `emptyText`, `subtitle`.
- `toast`: the first argument of `toast(...)` and `toast.*(...)`.
- `setter`: the first argument of a call named `set…Error`, `set…Message` or `set…Notice` (`setError`, `setFormMessage`), fallbacks and both sides of a condition included. Lone lower-case words are not counted: `form.setError('email', …)` names a field.
- `field`: object fields with one of the text field names above.

On the website (`EXTRA_TEXT_FIELDS`, `RESOLVE_CONSTS`) it also knows `lead`, `intro`, `eyebrow`, `kicker`, `windowTitle`, `shotAlt`, `answer`, `question`, `cta`, `sub` and `body`, and it follows a constant of the same file to its text: `const NOTE = 'Some text'` counts, on the line of the constant, when the file shows `{NOTE}`, `title={NOTE}` or `{TABLE[key]}`. The dashboard is counted without this, so its baseline did not move.

It skips tests, code elements (`<code>`, `<pre>`, `<kbd>`), class names, ids, URLs, SQL and shell samples, strings made only of never-translate terms (the `error` list of `packages/i18n/glossary.json`), and everything inside `t(...)`, `t.rich(...)` or a function made by `useTranslations` / `getTranslations`.

### Buckets

A language is switched on for a surface only when its buckets are at zero.

| Bucket | Files |
| --- | --- |
| `site-content` | `apps/website/src/lib/content`: the English source of the marketing content, exported to the catalogs later; also the long content outside that folder, translated with the documentation (the startup database guide written in JSX, the generated function templates) |
| `site-legal` | the pages `privacy`, `terms`, `subprocessors` and `careers/privacy`, the regional privacy components (`components/regional-privacy*.tsx`) and `lib/subprocessors.ts` |
| `site` | the rest of `apps/website/src` (the cookie consent banner included), without `/design` (internal) and `/kvkk` (a Turkish document) |
| `app-auth` | login, signup, password flows, `cli-authorize`, `unsubscribe`, the auth shell |
| `app-console` | `app/console`, `app/dashboard/admin`, `components/console`, `lib/decks`, components only the console imports |
| `app-lib` | the rest of `lib`, and `contexts` |
| `app-dashboard` | everything else in the dashboard |

`lib/tours/definitions` (the deliberate source of the tours) and the `%5Fmd` preview are not scanned. Globs live in `scripts/i18n-lint.config.mjs`; the first bucket that matches a file owns it.

### The ratchet

`scripts/i18n-lint.baseline.json` holds one count per file. What a difference from it means depends on whether the bucket is armed (`ARMED` in `scripts/i18n-lint.config.mjs`):

| Bucket | Total rises | A file differs from the baseline |
| --- | --- | --- |
| armed | the run fails | the run fails, so the baseline follows every drop |
| not armed | warning | warning |

`site` is armed: all of its text is in the catalogs, so hardcoded text in a website page or component fails CI. `site-content` and `site-legal` only report, as their English source stays in the code, and so do the dashboard's buckets until their text is extracted. **Arm a bucket in the same change that starts extracting it**, with its baseline regenerated in that change. `--strict` treats every bucket as armed, for local use. An unknown name in `ARMED` fails the run. A missing baseline and `STRICT_PATHS` fail whatever is armed.

Text may move between files of one bucket. After moving text into a catalog:

```
node scripts/i18n-lint.mjs --update-baseline
```

It refuses to raise an armed bucket (with `--strict`, any bucket). `--force-raise <bucket>` does it on purpose; give the reason in the commit message. Once a folder is at zero, add its glob to `STRICT_PATHS`. After a merge conflict in the baseline, take either side and run the command again.

`--list` prints the strings, `--files` the count per file, `--bucket <name>` and `--path <glob>` narrow the run, `--json` prints everything.

### Opting out

The reason after `--` is mandatory.

```tsx
<span>Acme Corp</span> {/* i18n-lint-disable-line -- sample company name */}
// i18n-lint-disable-next-line -- sent to the log only
// i18n-lint-disable-file -- exported to the catalog by a script
```

### Limits

It favours precision, so zero does not prove that nothing is left. It does not see text in fields and attributes outside the list above, in `throw new Error('…')`, in other calls, strings returned from functions, or constants imported from another file. Lone lower-case words in fields and attributes are taken for ids. The `en-XA` pseudo-locale shows those on screen, and `i18n-sweep` lists them for the website.

## Catalogs: `i18n-verify`

Errors: a key that English does not have, an empty value, invalid ICU syntax, different arguments, tags or `select` branches, a plural branch the language needs and lacks, a wrongly written product name, a banned phrasing, a lost never-translate term. Warnings: unusual length, a lost product term that is also an ordinary word, plural branches that only matter for large numbers.

**Notes for translators** live in `apps/<app>/messages-notes/<namespace>.json`: a flat object from a key path inside the namespace (a message or a group) to one line. Write one when the English text does not say enough: what a placeholder stands for, verb or noun, where a label sits, how much room it has. A note whose path does not exist in the English catalog, or a notes file without a catalog of that name, is an error. `--missing --json` puts the notes of the listed keys and of their groups on each entry, as `notes: { "<path>": "<note>" }`.

**Text that is never translated** goes into a namespace of its own that is listed in `apps/<app>/messages/source-only.json` (`["llms"]`, the text of `llms.txt` and `llms-full.txt`). It is never reported as missing or stale, a translation file for it is an error, the pseudo-locale leaves it out and the website does not load it per language. Only text that stays English wherever it appears belongs there: `llms`, and `service` (messages of the service that a page quotes, formatted with `englishTranslator` and marked `lang="en"`).

Missing and stale translations fail the run unless `--structure-only` is given. A missing key falls back to English on screen.

- `--locales tr,de` checks those languages only, also when they have no catalog yet.
- `--missing --json` prints `{ todo: [{ app, locale, namespace, keys: [{ key, reason, source, current? }], notes? }] }`, with `reason` `missing` or `stale`.
- `--lock` runs after translating. It records in `messages/.lock/<locale>/<namespace>.json` which English text each translation belongs to. A key whose English text changed while its translation did not stays stale; `--lock --accept-unchanged` confirms that the old translation is still right.

### Limits

It compares structure and wording rules, not meaning. The ICU parser is our own (`scripts/i18n/icu.mjs`): it covers arguments, `number` / `date` / `time`, `plural`, `selectordinal`, `select`, `#`, tags and quoting, and it does not validate number and date skeletons. Arguments are compared as sets for the whole message and for each `select`, `other` and `=n` branch; the plural branches that exist in only one of the two languages are covered by the whole-message comparison.

## Pseudo-locale

`node scripts/i18n/pseudo.mjs` writes `messages/en-XA/` (ignored by git): accented letters, about 35% longer, in brackets. Text without brackets on screen was never moved into a catalog. Text with a missing closing bracket is cut off.

## Dashboard

`apps/admin-ui` uses `next-intl` without language URLs. `lib/i18n/request-locale.ts` picks the language of a request (cookie, `Accept-Language`, time zone hint; its hosts are not behind Cloudflare, so there is no country) from the list of its surface: `I18N_CONSOLE_LOCALES` for the operator console (`admin.<domain>`, or `/console` on a single host), `I18N_APP_LOCALES` for the rest. The lists are read at run time. With neither set there is only English and no language menu.

### Adding a string

1. Put the English text in `apps/admin-ui/messages/en/<namespace>.json`. A new namespace also needs an entry in `lib/i18n/messages.ts`.
2. Read it with `const t = useTranslations('common.language')` and `t('label')`. Keys are typed: an unknown one does not compile.

```json
{ "invites": "{count, plural, one {# invite} other {# invites}}" }
```

- Plurals are ICU plurals, never `n === 1 ? … : …`: other languages have more than two forms.
- One message is one whole sentence. Do not join fragments; use arguments and `t.rich` for links inside a sentence.
- A missing translation shows the English text. Production never shows a raw key and never throws.

### Dates and numbers

- `lib/format.ts` follows the interface language in the browser, outside React too. On a server it always prints English, because one process renders many visitors at once. Text that is part of the server's HTML takes `useFormatter()` instead.
- The server and the first client render use UTC. The provider switches to the browser's time zone right after hydration, so there is no mismatch.
- There is no global `now`: it would freeze "5 minutes ago" in an open tab. Pass one: `format.relativeTime(date, useNow({ updateInterval: 60_000 }))`.

### Running it locally

```
cd apps/admin-ui
npm run i18n:pseudo
I18N_APP_LOCALES=en,tr,ar,en-XA npm run dev
```

Run `npm run i18n:pseudo` again after changing an English catalog. The pseudo-locale works under `next dev` only; a production server drops it from the lists. Choose it in the language menu.

### Rules

- **Nonce**: an inline script needs the request's CSP nonce (`NONCE_HEADER`), or the browser blocks it.
- **Hint cookie**: the server never deletes or expires `bf_tz_locale`; it is the loop guard of the time zone script. `bf_locale` holds explicit choices only, so a detected language is never written to it or to the profile.
- **Font constants**: `Inter`, `Manrope` and `SourceCodePro` in `app/layout.tsx` keep their names, and `.bf-scope` stays on `<html>` (`packages/ui/scripts/check-fonts.mjs`).
- **Saved language**: after sign-in the account's saved language wins over the cookie, except when the language was chosen in this tab while signed out (`bf_locale_pending` in `sessionStorage`): that choice wins and is saved. The rules and the no-loop invariant are in `lib/i18n/profile-sync.ts`.
- **Native names**: language names come from the registry (`nativeName()` in `lib/i18n/use-language.ts`), never from a literal, and the list is rendered only while its menu is open. A name on screen downloads the font of its script.

## Website

`apps/website` serves three hosts and all of its languages from one build. `I18N_SITE_LOCALES` (for example `en,tr`) is read when the server starts; without it only English is on and nothing below is visible. Set all four `I18N_*_LOCALES` lists to the same values on every deployment: the language cookie is shared by all hosts, and so is the time zone hint of the dashboard and the console.

**Addresses.** Every language is served at the same address; the reader's preference decides, never the address. `ADDRESS_MODE` in `src/lib/i18n/href.ts` says so: it is `"plain"`. `src/lib/i18n/routing.ts` makes the decision and applies the host rules; `src/middleware.ts` turns it into a response and passes the language on in `x-bf-locale` and `x-bf-locale-source`.

| Request | Answer |
| --- | --- |
| Any page | Rendered in place in the negotiated language: `bf_locale` cookie, country, `Accept-Language`, English |
| `/en/…` | 308 to the address without a prefix |
| Prefix of any other language (`/tr/…`), switched on or not | 307 to the address without a prefix |
| `/design`, `/kvkk` | One language, never negotiated |

A `fetch` from an open page gets the same language as the page, so a client-side navigation stays in it. The language menu writes `bf_locale` and loads the current address again: the root layout holds `<html lang>`, so a new language needs a new document. From a page in one language it goes to the home page.

**Country.** The three hosts are behind Cloudflare, which sends the visitor's country in `CF-IPCountry`. `localeForCountry()` of `@basefyio/i18n/countries` knows the language of a country, from the same table as the time zones, plus a short list of countries that lead to English. The country wins over the browser's language: a reader in Turkey with an English browser gets Turkish, one in the United States with a Turkish browser gets English, and the language menu overrides both for good. `XX` (unknown), `T1` (Tor), a country whose language is off and a country without one dominant language of ours (Canada, India, Switzerland) give none; then `Accept-Language` decides. The header is trusted for the language of the page and for nothing else: whoever reaches the server without Cloudflare can send any value, so never base access, prices, tax or consent on it. The dashboard and the console are not behind Cloudflare and use the browser's time zone instead (see "Dashboard"); the site neither reads nor writes `bf_tz_locale`.

**Crawlers.** The country counts only when the request names at least one language in `Accept-Language`, as every browser does. A crawler or a monitor sends no `Accept-Language` (or `*`) and no cookie, so it gets English from any country: all languages share one address, and the English page is the one to index. The canonical is the one address, and there is no hreflang and no second sitemap entry. Analytics events and the Google page view carry `page_language`, since the address does not tell.

**Caching.** Pages are `private, no-cache, must-revalidate`. That is what keeps them out of shared caches: Next.js overwrites the `Vary: Accept-Language, Cookie` of the middleware on rendered pages, so a cache cannot tell the languages apart. Do not put a shared cache in front of them. `scripts/cache-policy.test.mjs` fails when a page loses that header.

A browser's history does not ask the server: after a change of language, Back could show a page in the old one. `components/i18n/restored-language.tsx` loads such a page again, once. It acts only on a page restored from history, never on the document after a reload, so it cannot loop (`src/lib/i18n/restored-page.ts`).

**Prefixed mode.** With `ADDRESS_MODE = "prefixed"` every language but English has the registry's prefix (`/tr/pricing`, `docs.<apex>/tr/auth`, `status.<apex>/tr`). A page load without a prefix is redirected (307) to the negotiated language, a prefix is never redirected for language, and pages get hreflang links and one sitemap entry per language. Search engines can only list a translated page that has its own address, so this mode is kept and tested for the day translated pages should rank. It is a constant because the browser bundle and the server need the same answer. There is no `[locale]` folder: the prefix is taken off before rendering.

**Add a string.** See "Website: writing text" below.

**Add a page.** Nothing special: use `buildMetadata` with the English path, and it gets its canonical and `og:locale` (in prefixed mode hreflang too); list it in `src/app/sitemap.ts` once. A route folder or docs page must not be named like a language prefix (a test checks this). A page in one language goes into `EXCLUDED` in `src/lib/i18n/href.ts`.

**Links.** Always write the plain address. `Link`, `Button`, `NavLink` and `StatusPill` add what the address mode asks for (nothing in plain mode), also on absolute links to our own three hosts; elsewhere use `LocaleLink` or `LocaleAnchor` from `src/ui/locale-link.tsx`, and `localizeHref` for `router.push`. `npm run seo:check` rejects other imports of `next/link`, `<a href="/…">` and hand-written prefixes.

**English-only bodies.** `hasTranslation(kind, slug, locale)` in `src/lib/i18n/translations.ts` decides whether the body of a page exists in a language. It covers blog posts, releases, docs pages, the detail pages of `compare`, `guides`, `learn`, `integrations` and `use-cases`, job postings and their apply pages, and the legal pages (`/privacy`, `/terms`, `/subprocessors`, `/careers/privacy`). While it says no, which it does for all of them today, a reader of another language gets the English body in the localized frame, marked `lang="en" dir="ltr"`, its canonical is the English address, and in prefixed mode it has no hreflang and no sitemap entry for that language. Index and marketing pages follow the catalogs. A new page with its own English body goes into `contentOf` and follows the three rules below. `llms.txt`, `llms-full.txt`, `feed.xml`, the Open Graph images and the `.md` twins are English only.

- **Marking.** `lang="en"` sits on text that really is English and on nothing else, or a screen reader reads Turkish with an English voice. Spread `bodyLanguage(path)` (or `recordLanguage()` for the titles in a list) on the element of the record text itself, not on a container that also holds the template's headings and buttons; primitives take it as `language`, `titleLanguage`, `listLanguage` or `captionLanguage`. The built-in words of a primitive that can sit inside an English body ("Copy", "Note") mark themselves with `frameText(locale)`. All of these are empty objects on an English page, so its markup carries no mark.
- **Notice.** `<EnglishOnlyNotice />` goes above the body: one line in the reader's language, nothing in English and nothing once the body is translated. It marks itself, so it may stand inside an element marked as English. Two pages carry none: a job's apply page (the form is translated, only the posting's title and meta line are English) and `/careers/privacy` (its own introduction names its languages).
- **Head.** While `hasTranslation` says no, everything in `<head>` and in the JSON-LD is the English source, as the canonical is the English address; only the visible frame follows the reader. Once it says yes, all of it follows. The middleware passes the answer on in `x-bf-content-locale` (`contentLocale` of `getSiteLocale()`). Catalog text for a title, a description or JSON-LD on such a page comes from `getHeadTranslations(namespace)`, never from `getTranslations`; a breadcrumb item has a `schemaName` beside its visible `name`. The title of a "not found" answer has no body and follows the reader.

**Dates and numbers** follow the language of the page. Dates and times come from `src/lib/i18n/dates.ts`, numbers, prices, rates and percentages from `src/lib/i18n/numbers.ts`; both take the locale (`useLocale()`, or `getLocale()` in an async component) and are light enough for the browser. English is not one style there: each helper or style keeps what its places have always printed (month first in the blog, day first on the status page, "2000" without a separator in a form message), so pick the one that prints the English you want. Prices stay US dollars. Unit words ("GB", "ms", "min") stay beside the figure. Numbers in a message are best passed as numbers (`{n, number}`, `#`). JSON-LD dates and prices and `<time dateTime>` keep the machine format. `src/lib/i18n/dates.test.ts` fails on a formatter fixed to `"en-US"` or `"en-GB"` anywhere else but in the English phrases of `lib/content/plan-facts.ts`. **Tabs that remember a choice** (`syncKey`) store `syncId`, an id, not the label, which is translated. **Meta `keywords`** stay English in every language by decision: search engines ignore them.

**Text an API delivers** (incident titles, updates and postmortems, the names of the status page's components, job postings) stays as delivered: people write it in English. Put `lang="en" dir="ltr"` on the element that holds it, only on another language, and not on a container that also holds translated text (`components/careers/api-text.ts`).

**Never** delete or expire `bf_tz_locale` on the server (it is the reload guard of the dashboard, on the same cookie domain). Show native language names only in an open menu: a visible "Русский" makes every reader download the Cyrillic font.

## Website: writing text

The English text lives only in `apps/website/messages/en/`. Code holds keys.
Notes for translators are in `apps/website/messages-notes/<namespace>.json` (see "Catalogs").

### Namespaces

| File | Holds |
| --- | --- |
| `shell.json` | header, menus, footer, closing band, theme control, cookie banner, "new version" notice |
| `ui.json` | the built-in words of the primitives in `src/ui` |
| `errors.json` | `screen`: `error.tsx` and `global-error.tsx`; `notFound`: the 404 page |
| `llms.json` | the English-only text of `llms.txt` and `llms-full.txt` (source-only) |
| `service.json` | messages of the service that pages quote in English (source-only) |
| `meta.json` | the default title and description, and the brand's JSON-LD |
| `language.json` | the language menu |

One file per area of the site, named after it (`home`, `pricing`, `careers`, …). Inside, one group per component. A page's own `<title>`, description and JSON-LD text go into the page's namespace, under `meta`. A new file is one import and one entry in `src/i18n/english.ts`; the types follow from there.

### Keys

- Named after the role, not the words: `shell.closing.title`, never `startWithOneProject`.
- The same English word in two roles gets two keys (`ui.limitsTable.docs` is a column heading, `docsLink` a link): other languages may need two words. The same thing named in several places is one key: a page's name in the menu and in the footer.
- Something a client component will read on its own must be a group, not a single string at the top of the file: `ClientMessages` takes groups.
- A key that does not exist does not compile. Neither does a computed key, unless its type is a union of keys: `` t(`items.${key}.label`) `` works when `key` is typed.

### Messages

One message is one whole sentence. Links, emphasis, code and screen-reader-only words inside it are tags, and the code says what a tag draws:

```json
"prompt": "Drop {noun} here, or <choose>choose a file</choose>",
"source": "Source: <link>{source}</link>"
```

```tsx
t.rich("source", { source: label, link: (words) => <Link href={href}>{words}</Link> })
```

- A single apostrophe next to a brace quotes it: `'{name}'` prints `{name}`. Write `''{name}''` for quote marks around a value, or use `’`. `i18n-verify` rejects the single one.
- A tag and an argument need different names: both are looked up in the same object.
- The spaces around a tag belong to the message. `Copy<hidden> {subject}</hidden>` lets a translator put the subject first.
- Counts are ICU plurals, and `#` or `{n, number}` prints the number in the reader's format:

```json
"freePlan": "Free plan: {price}, {projects, plural, one {# project} other {# projects}}, {database} database. No card needed."
```

```tsx
t("freePlan", { price: "$0", projects: 2, database: "1 GB" })
```

Pass the number itself, not a formatted string. Write `other` and every form English has; translators add theirs.

### Server components

`const t = await getTranslations("shell.closing")` in an async component, `const t = useTranslations("ui.callout")` in one that is not async. Both read the request's language, and English on `/design` and on the 404 page of a missing file.

### Client components

The message formatter weighs about 13 kB gzipped. It is on no page that does not need it, and the root layout has no message provider. In order of preference:

1. **Text as props.** The server parent reads the messages and passes strings: `<ThemeSelect text={{ label: t("label"), … }} />`. The component exports the type of its `text` (`Record<"label" | …, string>`), so a missing one does not compile. Everything in the shell, and everything else that is on many pages, works this way.
2. **A server half and a browser half**, when many places use the component. `copy-button.tsx` has no `"use client"`: it calls `useTranslations` and renders `CopyButtonClient` from `copy-button-client.tsx` with the finished words. Callers see no difference.
3. **`<ClientMessages paths={["ui.field", "careers.apply"]}>`** around a subtree with a lot of text, plurals or validation messages: a form. Below it, client components call `useTranslations`. Only the named groups travel to the browser. The nearest one counts, so an inner one must name everything its subtree reads.
4. **A subtree loaded on demand** gets its messages as data from `clientMessages([...])` and brings `MessagesProvider` along in its own chunk: `components/enterprise/assessment-modal.tsx`. Importing `ClientMessages` anywhere on the page would load the formatter at once.

`next build` prints the first-load size of every page: a jump of 13 kB means a client component reached `useTranslations`. A group that was not handed over throws in development and shows nothing in production. A component that calls `useTranslations` with no `ClientMessages` above it throws everywhere.

`optimizePackageImports: ['next-intl']` in `next.config.mjs` is part of this: without it, reading a message on the server puts the provider on the page.

A client component on many pages whose message holds a value known only in the browser (the docs search and tree) gets it with the place still in it: the server passes `t("noMatch", { query: "{query}" })`, the browser uses `fillText` or `fillParts` from `lib/fill-text.ts`. This does not do plurals.

### Primitives (`src/ui`)

Their built-in words are in `ui.json`. Primitives used on the server only, or split as in 2, need nothing from the caller. The form primitives (`Field`, `PrefixedInput`, `CountedTextarea`, `ErrorSummary`, `FileDrop`) run in the browser with the form, so the form needs `ClientMessages` with their groups: `ui.field`, `ui.input`, `ui.countedTextarea`, `ui.errorSummary`, `ui.fileDrop`. `Breadcrumb` and `CopyButton` inside a client component need `ui.breadcrumb` and `ui.copy`; `CommandPill` needs `ui.commandPill` and `ui.copy`. `Input`, `Select`, `Button` and `Link` have no words of their own.

A prop with a fixed set of words (`dateLabel="Read"`, `appliesTo="Hosted"`) is a name, mapped to a message inside the primitive. A new value needs a message.

### Data modules

They hold addresses and message keys, never text. `components/site/nav.ts`: `siteNav()` returns entries such as `{ key: "pricing", href, glyph }`, where `NavKey` is `keyof` the catalog, so an entry without a message does not compile. `translateNav(nav, t)` turns them into labels in the server component that draws them. A helper that takes a translator types it as `Translator<"shell.nav">` (`src/i18n/translator.ts`).

### Error screens

`error.tsx` and `global-error.tsx` have no server parent and may render outside everything. `useErrorText()` starts in English and fetches the language's `errors.json` only when a screen is shown. Messages in `errors.screen` are plain text: no arguments, no tags (a test checks this).

### Never in a catalog

Code samples, shell commands, file names, tool and permission names, identifiers, URLs, e-mail addresses, language names, and the product name on its own. Inside a sentence the product is always `basefyio`. Where the lint counts one of these, opt out with the reason. In JSX put the comment on its own line above; after the text on the same line it leaves a space on the page. The Open Graph images and the feed's title are English by decision.

### Checking a change

```
cd apps/website
node ../../scripts/i18n/pseudo.mjs --app website
I18N_SITE_LOCALES=en,tr,en-XA npm run dev
```

The pseudo-locale has no address of its own. Set the cookie `bf_locale=en-XA` in the browser (`document.cookie = "bf_locale=en-XA; path=/"`) and open the plain address. Delete `messages/en-XA` before `next build`, or its catalogs end up in the bundle.

### Looking at the pages

```
cd apps/website
node scripts/i18n-sweep.mjs [--only <part of host/path>] [--json]
```

It starts `next dev` with `en-XA` and mocked upstream data (`scripts/i18n-sweep.fixtures.cjs`), opens every sitemap address of the three hosts, the 404 page and a few pages the sitemap does not list, opens the menus and dialogs of the frame, and reads every text node, `aria-label`, `title`, `alt` and `placeholder`, hidden ones included. It prints, by address and element:

- plain English outside code and outside `lang="en"`, and English values inside a translated sentence;
- translated text inside `lang="en"`;
- a translated head or JSON-LD on a page with an English body, plain English in the head of a translated one, and a missing or needless English-only notice.

Exit code 1 when there is anything. It needs Playwright with Chromium (`npm ci` in `e2e`, or `SWEEP_PLAYWRIGHT=<folder that has it>`) and the `.next` folder for itself; it deletes `messages/en-XA` and stops its server at the end. What may stay English is in `scripts/i18n-sweep.allow.mjs`, each entry with its reason; keep it short. It cannot see dates and numbers fixed to English (`Intl` writes `en-XA` as English), text that needs a rare state, or English that is wrongly marked as English.
