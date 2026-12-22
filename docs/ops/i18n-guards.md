# i18n guards

Automated checks that keep the interface translatable. English is the source language. Translations live only in catalogs, `apps/{admin-ui,website}/messages/<locale>/<namespace>.json`; the language list, negotiation, glossary and style guides live in `packages/i18n`.

## What runs

| Command | What it does | CI job |
| --- | --- | --- |
| `node scripts/i18n-lint.mjs` | Counts hardcoded user-visible text. In an armed bucket the number only goes down. | Admin UI — typecheck |
| `node scripts/i18n-verify.mjs --structure-only` | Compares every translation with the English catalog. | Design guards |
| `node packages/i18n/scripts/build-zones.mjs --check-locales` | The time zone table matches its inputs. | Design guards |
| `node scripts/i18n/pseudo.mjs` | Builds the `en-XA` pseudo-locale from the English catalogs. | not run |

Tests: `node --test scripts/i18n-lint.test.mjs scripts/i18n-verify.test.mjs scripts/i18n/pseudo.test.mjs packages/i18n/test/i18n.test.mjs`.

## Hardcoded text: `i18n-lint`

It needs the `typescript` package of an app (`npm ci` in `apps/admin-ui`): without a parser, JSX text cannot be told from generics and comparisons. Everything else is plain Node 20.

It reports, in `apps/admin-ui/{app,components,lib,contexts}` and `apps/website/src`:

- `jsx-text`: text between tags.
- `jsx-expression`: strings an expression in JSX can evaluate to (`{busy ? 'Saving…' : 'Save'}`). Conditions and call arguments are not results.
- `attribute`: `aria-label`, `alt` and the text fields: `label`, `title`, `description`, `placeholder`, `text`, `message`, `heading`, `confirmText`, `confirmLabel`, `cancelText`, `cancelLabel`, `summary`, `desc`, `hint`, `caption`, `note`, `tooltip`, `helperText`, `emptyText`, `subtitle`.
- `toast`: the first argument of `toast(...)` and `toast.*(...)`.
- `setter`: the first argument of a call named `set…Error`, `set…Message` or `set…Notice` (`setError`, `setFormMessage`), fallbacks and both sides of a condition included. Lone lower-case words are not counted: `form.setError('email', …)` names a field.
- `field`: object fields with one of the text field names above.

It skips tests, code elements (`<code>`, `<pre>`, `<kbd>`), class names, ids, URLs, SQL and shell samples, strings made only of never-translate terms (the `error` list of `packages/i18n/glossary.json`), and everything inside `t(...)`, `t.rich(...)` or a function made by `useTranslations` / `getTranslations`.

### Buckets

A language is switched on for a surface only when its buckets are at zero.

| Bucket | Files |
| --- | --- |
| `site-content` | `apps/website/src/lib/content`: the English source of the marketing content, exported to the catalogs later |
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

`ARMED` starts empty: until there is a translation mechanism, new interface text on other branches must not fail CI. **Arm a bucket in the same change that starts extracting it**, with its baseline regenerated in that change. `--strict` treats every bucket as armed, for local use. An unknown name in `ARMED` fails the run. A missing baseline and `STRICT_PATHS` fail whatever is armed.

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

It favours precision, so zero does not prove that nothing is left. It does not see text in fields and attributes outside the list above, in `throw new Error('…')`, in other calls, or strings returned from functions. Lone lower-case words in fields and attributes are taken for ids. The `en-XA` pseudo-locale shows those on screen.

## Catalogs: `i18n-verify`

Errors: a key that English does not have, an empty value, invalid ICU syntax, different arguments, tags or `select` branches, a plural branch the language needs and lacks, a wrongly written product name, a banned phrasing, a lost never-translate term. Warnings: unusual length, a lost product term that is also an ordinary word, plural branches that only matter for large numbers.

Missing and stale translations fail the run unless `--structure-only` is given. A missing key falls back to English on screen.

- `--locales tr,de` checks those languages only, also when they have no catalog yet.
- `--missing --json` prints `{ todo: [{ app, locale, namespace, keys: [{ key, reason, source, current? }] }] }`, with `reason` `missing` or `stale`.
- `--lock` runs after translating. It records in `messages/.lock/<locale>/<namespace>.json` which English text each translation belongs to. A key whose English text changed while its translation did not stays stale; `--lock --accept-unchanged` confirms that the old translation is still right.

### Limits

It compares structure and wording rules, not meaning. The ICU parser is our own (`scripts/i18n/icu.mjs`): it covers arguments, `number` / `date` / `time`, `plural`, `selectordinal`, `select`, `#`, tags and quoting, and it does not validate number and date skeletons. Arguments are compared as sets for the whole message and for each `select`, `other` and `=n` branch; the plural branches that exist in only one of the two languages are covered by the whole-message comparison.

## Pseudo-locale

`node scripts/i18n/pseudo.mjs` writes `messages/en-XA/` (ignored by git): accented letters, about 35% longer, in brackets. Text without brackets on screen was never moved into a catalog. Text with a missing closing bracket is cut off.

## Dashboard

`apps/admin-ui` uses `next-intl` without language URLs. `lib/i18n/request-locale.ts` picks the language of a request (cookie, `Accept-Language`, time zone hint) from the list of its surface: `I18N_CONSOLE_LOCALES` for the operator console (`admin.<domain>`, or `/console` on a single host), `I18N_APP_LOCALES` for the rest. The lists are read at run time. With neither set there is only English and no language menu.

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

`apps/website` serves three hosts and all of its languages from one build. `I18N_SITE_LOCALES` (for example `en,tr`) is read when the server starts; without it only English is on and nothing below is visible. Set all four `I18N_*_LOCALES` lists to the same values on every deployment: the time zone hint cookie is shared by all hosts.

**Addresses.** English has no prefix (`/pricing`), other languages have the registry's (`/tr/pricing`, `docs.<apex>/tr/auth`, `status.<apex>/tr`). There is no `[locale]` folder: `src/lib/i18n/routing.ts` takes the prefix off, applies the host rules and puts it back on redirects; `src/middleware.ts` turns the decision into a response and passes the language on in `x-bf-locale` and `x-bf-locale-source`.

| Request | Answer |
| --- | --- |
| No prefix | Negotiated: `bf_locale` cookie, `Accept-Language`, time zone hint, English. Another language than English gives a 307 to its prefix |
| Prefix of an enabled language | That language. Never redirected for language |
| `/en/…` | 308 to the address without a prefix |
| Prefix of a language that is off | 307 to the address without a prefix |
| `/design`, `/kvkk` | One language, never negotiated; their prefixed forms go to the plain address (307) |

Only page loads are redirected for language. A `fetch` from an open page is not, because client-side navigation keeps the root layout and its `<html lang>`. Next.js overwrites `Vary` on rendered pages, so only the redirects carry `Vary: Accept-Language, Cookie`; pages are `private, no-cache`. Do not put a shared cache in front of them.

**Add a string.** Put it in `apps/website/messages/en/<namespace>.json`. For a new namespace, also add it to `ENGLISH` in `src/i18n/request.ts` and to `src/i18n/types.d.ts`. Read it with `getTranslations` (`next-intl/server`) in server components. Client components get their strings as props, or the namespace through `NextIntlClientProvider` in the root layout, which passes none today.

**Add a page.** Nothing special: use `buildMetadata` with the English path, and it gets its canonical, hreflang and `og:locale`; list it in `src/app/sitemap.ts` once, and every language follows. A route folder or docs page must not be named like a language prefix (a test checks this). A page in one language goes into `EXCLUDED` in `src/lib/i18n/href.ts`.

**Links.** Always write the English address. `Link`, `Button`, `NavLink` and `StatusPill` add the prefix, also on absolute links to our own three hosts; elsewhere use `LocaleLink` or `LocaleAnchor` from `src/ui/locale-link.tsx`, and `localizeHref` for `router.push`. `npm run seo:check` rejects other imports of `next/link`, `<a href="/…">` and hand-written prefixes.

**English-only bodies.** `hasTranslation(kind, slug, locale)` in `src/lib/i18n/translations.ts` decides whether the body of a page exists in a language. It covers blog posts, releases, docs pages, the detail pages of `compare`, `guides`, `learn`, `integrations` and `use-cases`, job postings and their apply pages, and the legal pages (`/privacy`, `/terms`, `/subprocessors`, `/careers/privacy`). While it says no, which it does for all of them today, the prefixed page shows the English body in the localized frame, marked `lang="en" dir="ltr"` (`bodyLanguage`), its canonical is the English address, and it has no hreflang and no sitemap entry. Index and marketing pages follow the catalogs. A new page with its own English body goes into `contentOf` and spreads `bodyLanguage(path)` on the element that holds it. `llms.txt`, `llms-full.txt`, `feed.xml`, the Open Graph images and the `.md` twins are English only.

**Never** delete or expire `bf_tz_locale` on the server (it is the reload guard), and show native language names only in an open menu: a visible "Русский" makes every reader download the Cyrillic font.
