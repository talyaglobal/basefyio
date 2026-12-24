# i18n guards

Automated checks that keep the interface translatable. English is the source language. Translations live only in catalogs, `apps/{admin-ui,website,platform-api}/messages/<locale>/<namespace>.json` (`platform-api`: the e-mails); the language list, negotiation, glossary and style guides live in `packages/i18n`.

## What runs

| Command | What it does | CI job |
| --- | --- | --- |
| `node scripts/i18n-lint.mjs` | Counts hardcoded user-visible text. In an armed bucket the number only goes down. | Admin UI — typecheck |
| `node scripts/api-error-lint.mjs` | Counts error texts of the API without a code (the number only goes down) and compares the coded ones with the dashboard's catalog. | Admin UI — typecheck |
| `node scripts/i18n-verify.mjs --structure-only` | Compares every translation, catalogs and long content, with its English text. | Design guards |
| `node packages/i18n/scripts/build-zones.mjs --check-locales` | The time zone table matches its inputs. | Design guards |
| `node scripts/i18n/pseudo.mjs` | Builds the `en-XA` pseudo-locale from the English catalogs. | not run |
| `node scripts/i18n-sweep.mjs` in `apps/website` | Opens every page of the site in `en-XA` and lists what is still in plain English. | not run |

Tests: `node --test scripts/i18n-lint.test.mjs scripts/api-error-lint.test.mjs scripts/i18n-verify.test.mjs scripts/i18n/long-content.test.mjs scripts/i18n/pseudo.test.mjs packages/i18n/test/i18n.test.mjs`, and `npm test` in `apps/website`.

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
| `site-content` | `apps/website/src/lib/content` and the startup database guide. The records of the SEO pages keep their English text in the code and opt out with that reason: it is exported and translated from there ("Long content") |
| `site-legal` | the pages `privacy`, `terms`, `subprocessors` and `careers/privacy`, the regional privacy components (`components/regional-privacy*.tsx`) and `lib/subprocessors.ts` |
| `site` | the rest of `apps/website/src` (the cookie consent banner included), without `/design` (internal) and `/kvkk` (a Turkish document) |
| `app-auth` | login, signup, password flows, `cli-authorize`, `mobile-authorize`, `mobile-callback`, `unsubscribe`, the auth shell, the Turnstile widget |
| `app-console` | `app/console`, `app/dashboard/admin`, `components/console`, `lib/decks`, components only the console imports |
| `app-lib` | the rest of `lib`, and `contexts` |
| `app-dashboard` | everything else in the dashboard |

`lib/tours/definitions` (the deliberate source of the tours) and the `%5Fmd` preview are not scanned. Presentations stay English (slides and exported files): their files carry `i18n-lint-disable-file`. Globs live in `scripts/i18n-lint.config.mjs`; the first bucket that matches a file owns it.

### The ratchet

`scripts/i18n-lint.baseline.json` holds one count per file. What a difference from it means depends on whether the bucket is armed (`ARMED` in `scripts/i18n-lint.config.mjs`):

| Bucket | Total rises | A file differs from the baseline |
| --- | --- | --- |
| armed | the run fails | the run fails, so the baseline follows every drop |
| not armed | warning | warning |

`site` and `app-auth` are armed: all of their text is in the catalogs, so hardcoded text in a website page or in a sign-in page of the dashboard fails CI. `site-content` and `site-legal` are at zero and their files are in `STRICT_PATHS`. The other buckets of the dashboard only report until their text is extracted. **Arm a bucket in the same change that starts extracting it**, with its baseline regenerated in that change. `--strict` treats every bucket as armed, for local use. An unknown name in `ARMED` fails the run. A missing baseline and `STRICT_PATHS` fail whatever is armed.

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

- `--only catalogs` or `--only content` checks the messages or the long content alone.

- `--locales tr,de` checks those languages only, also when they have no catalog yet.
- `--missing --json` prints `{ todo: [{ app, locale, namespace, keys: [{ key, reason, source, current? }], notes? }], content: [{ app, locale, kind, slug, source, file, words, reason, changed? }] }`, with `reason` `missing` or `stale`. `changed` names the headings, front matter keys or record paths whose English text changed.
- `--lock` runs after translating. It records in `messages/.lock/<locale>/<namespace>.json` which English text each translation belongs to. A key whose English text changed while its translation did not stays stale; `--lock --accept-unchanged` confirms that the old translation is still right.

### Limits

It compares structure and wording rules, not meaning. The ICU parser is our own (`scripts/i18n/icu.mjs`): it covers arguments, `number` / `date` / `time`, `plural`, `selectordinal`, `select`, `#`, tags and quoting, and it does not validate number and date skeletons. Arguments are compared as sets for the whole message and for each `select`, `other` and `=n` branch; the plural branches that exist in only one of the two languages are covered by the whole-message comparison.

## Long content

Documentation pages, changelog entries, blog posts, the records of the SEO pages and the legal pages. Same rule as everywhere: one address per page, in the reader's language when the page is translated, otherwise the English text with the line "This page is available in English only" in the reader's language.

| Kind | English source | Translation |
| --- | --- | --- |
| `docs` | `apps/website/content/docs/<slug>.mdx` | `apps/website/content/i18n/<locale>/docs/<slug>.mdx` |
| `blog` | `apps/website/src/content/blog/<slug>.mdx` | `apps/website/content/i18n/<locale>/blog/<slug>.mdx` |
| `compare`, `guides`, `learn`, `integrations`, `use-cases` | `apps/website/src/lib/content/*.ts`, exported to `apps/website/content/records/<kind>/<slug>.json` | `apps/website/content/i18n/<locale>/<kind>/<slug>.json` |
| `function-templates` (what each secret is for) | the template files, exported to `apps/website/content/records/function-templates/` | `apps/website/content/i18n/<locale>/function-templates/<id>.json` |
| `changelog`, dated 2026-12-23 or later | `apps/admin-ui/content/changelog/<file>.md` | `apps/admin-ui/content/changelog-i18n/<locale>/<file>.md` |
| legal pages, the startup database guide | `apps/website/messages/en/legal.json`, `startupGuide.json` | the catalogs, like any other message |

Older changelog entries stay English (owner, 2026-12-23). Blog posts are all translated (since 2026-12-25).

**How a page picks its language.** `src/lib/i18n/translated.generated.ts` lists which page exists in which language. `hasTranslation()` reads it, and the body, the `<head>`, the JSON-LD, the `lang` attributes and the notice all follow that one answer. The list is generated from the files that exist; `i18n-verify` and the tests fail when it is out of date. A page from the catalogs counts as translated only when **all** of its messages are there: a legal text is never half translated. A record counts only when its paths are those of the English record, because a text is found by its place (`rows.2.basefyio`).

**Changelog.** The dashboard serves the entries: `/api/changelog?lang=tr`, `/api/changelog/<slug>?lang=tr`, `/api/changelog/latest?lang=tr`. Each entry says the language of its words in `lang`. `&only=translated` leaves the English ones out; the website lays that short list over the English one it already holds. Site and dashboard may run different releases for a while, so the page of a release trusts the `lang` of the answer, not its own list.

**Search.** The docs search of a language is `/api/docs-search/<locale>` (English: `/api/docs-search`). The language is in the address, so the file may be cached. It holds the text the reader sees: translated pages, and English ones marked as English. A translated page is also found by its English title, headings and keywords.

**Legal pages.** Above a translation stands `legal.binding`: the English text is the binding one. `/kvkk` and the Turkish applicant notice are Turkish originals and are not translated.

### Changing English text

- **A docs page or a changelog entry**: just edit it. The translations are reported as stale, with the headings that changed, and stay on screen until they follow. Nothing fails before the release check.
- **A record** (`src/lib/content/*.ts`), or a plan number a record names: run `npm run records:export` in `apps/website`; a test fails otherwise. When a row was added or removed, also run `node scripts/i18n/long-content.mjs --manifest`: the page is English until it is translated again.
- **A heading that has no id of its own**: its anchor comes from its words, and the translations carry the old one. `--missing` lists the page.

### Translating

```
node scripts/i18n-verify.mjs --only content --missing --locales tr     what is missing or stale
node scripts/i18n/long-content.mjs --batches 6000 --locales tr         the same in batches of about 6,000 words
node scripts/i18n/long-content.mjs --source docs/auth                  the text to translate, every heading with its anchor
node scripts/i18n-verify.mjs --only content --locales tr               checks the result
node scripts/i18n/long-content.mjs --lock --locales tr                 records it, and writes the list the site reads
```

What the checker insists on:

- The same front matter keys in the same order. Translated are `title`, `heading`, `description`, `nav`, `keywords` (docs), `title`, `description`, `tags` (blog), `title`, `summary` (changelog). Every other value is copied.
- The same headings, lists, tables and components in the same order. In docs every `##` and `###` ends with the English anchor, `\{#get-a-key\}`, so links from other pages keep working.
- Code blocks byte for byte, comments and `title="…"` included. The same inline code, link targets, `{{PLACEHOLDERS}}` and component attributes; only the `label` of a `<Callout>` is translated.
- In a record: the same paths, none empty.
- The wording rules and never-translate terms of the catalogs.
- In a changelog value no `\"`: the dashboard prints it as it stands. Use the quotation marks of the language.

`npm run docs:check` also compiles every translation as MDX. The locks are in `content/i18n/.lock/` and `content/changelog-i18n/.lock/`: one hash per page and part. `--lock` leaves a page stale whose English changed while its translation did not; `--accept-unchanged` confirms that the translation is still right.

A new kind of long content goes into `KINDS` (files) or `CATALOG_PAGES` (messages) in `scripts/i18n/long-content.mjs`, and into `contentOf` in `src/lib/i18n/translations.ts`.

## Pseudo-locale

`node scripts/i18n/pseudo.mjs` writes `messages/en-XA/` (ignored by git): accented letters, about 35% longer, in brackets. Text without brackets on screen was never moved into a catalog. Text with a missing closing bracket is cut off.

## Dashboard

`apps/admin-ui` uses `next-intl` without language URLs. `lib/i18n/request-locale.ts` picks the language of a request (`bf_locale` cookie, the language handed over by the website, `Accept-Language`, time zone hint; its hosts are not behind Cloudflare, so there is no country) from the list of its surface. The lists are read at run time. With none set there is only English and no language menu.

| Surface | List | Pages |
| --- | --- | --- |
| `auth` | `I18N_AUTH_LOCALES` | the sign-in pages in `AUTH_PATHS` (`lib/i18n/surface.ts`), on every host |
| `console` | `I18N_CONSOLE_LOCALES` | the operator console: every other page of `admin.<domain>`, or `/console` on a single host |
| `app` | `I18N_APP_LOCALES` | the rest |

`auth` is separate because its text is complete in the catalogs and the dashboard's is not: the sign-in pages can speak a language while everything behind them stays English. `AUTH_PATHS` must be exactly the pages of the `app-auth` bucket; `lib/__tests__/i18n-surface.test.ts` fails otherwise.

A client-side navigation keeps the root layout, and with it the language of the page before. When the next page's surface has another language for this visitor, `components/i18n-provider.tsx` shows nothing and loads the document again, once (`lib/i18n/surface-crossing.ts`). So a message in a toast does not survive the step from a Turkish sign-up page to an English dashboard.

How to write text: "Dashboard: writing text" below.

### Dates and numbers

- `lib/format.ts` follows the interface language in the browser, outside React too. On a server it always prints English, because one process renders many visitors at once. Text that is part of the server's HTML takes `useFormatter()` instead.
- The server and the first client render use UTC. The provider switches to the browser's time zone right after hydration, so there is no mismatch.
- There is no global `now`: it would freeze "5 minutes ago" in an open tab. Pass one: `elapsed(format, date, useNow({ updateInterval: 60_000 }))` (`lib/i18n/elapsed.ts`), which rounds down; `format.relativeTime` alone rounds to the nearest unit.

### Running it locally

```
cd apps/admin-ui
npm run i18n:pseudo
I18N_AUTH_LOCALES=en,tr,ar,en-XA I18N_APP_LOCALES=en,tr,ar,en-XA npm run dev
```

Run `npm run i18n:pseudo` again after changing an English catalog. The pseudo-locale works under `next dev` only; a production server drops it from the lists. Choose it in the language menu.

### Rules

- **Nonce**: an inline script needs the request's CSP nonce (`NONCE_HEADER`), or the browser blocks it.
- **Hint cookie**: the server never deletes or expires `bf_tz_locale`; it is the loop guard of the time zone script. `bf_locale` holds explicit choices only, so a detected language is never written to it or to the profile.
- **Handed over from the website**: `bf_site_locale` is the language the website showed when the reader followed a link here. `bf_locale` beats it, and it is never copied into `bf_locale`.
- **Sign-up language**: the sign-up page sends its language with the form when it has more than one, so the first mails match the page. After a Google or GitHub sign-up the dashboard saves it with the first profile load, only on an account without a language (`lib/i18n/profile-sync.ts`). An API without the field refuses the form: switch `I18N_AUTH_LOCALES` on only after that API is live, and off before the API is rolled back.
- **Font constants**: `Inter`, `Manrope` and `SourceCodePro` in `app/layout.tsx` keep their names, and `.bf-scope` stays on `<html>` (`packages/ui/scripts/check-fonts.mjs`).
- **Saved language**: the language chosen last wins, on the site or in the dashboard. After sign-in the dashboard compares the `bf_locale` cookie with `bf_locale_base` in its `localStorage`, the language at which cookie and account last agreed on this browser. A cookie that differs was chosen since: it is saved on the account (`User.locale`), and the mails follow. A cookie that is equal, missing or in a language that is off gives way to the account's language, which was then changed on another device. Without a base the cookie wins. A language chosen in this tab while signed out (`bf_locale_pending` in `sessionStorage`) wins over everything. A script that opens the dashboard with a `bf_locale` cookie therefore changes the account's saved language, unless it stops the write as `scripts/evidence/shots.mjs` does. The rules, the reasons and the no-loop invariant are in `lib/i18n/profile-sync.ts`.
- **Native names**: language names come from the registry (`nativeName()` in `lib/i18n/use-language.ts`), never from a literal, and the list is rendered only while its menu is open. A name on screen downloads the font of its script.

## Dashboard: writing text

The English text lives only in `apps/admin-ui/messages/en/`. Code holds keys. Moving text into a catalog never changes the English on screen: same words, same elements. The end-to-end tests select by it.

To move the text of an existing file, follow [Moving a dashboard file into the catalogs](i18n-extraction.md): the steps, the patterns and the traps.

### Where a string goes

| File | Holds | Who gets it |
| --- | --- | --- |
| `common.json` | text of components used in more than one segment (password field, plan card, language menu), the default page title | every page |
| `errors.json` | failed requests, keyed by the error's `code` | every page |
| `auth.json` | the sign-in pages; one group per page, `shell` for the frame, `shared` for words several of them use | the sign-in pages |
| `shell.json`, `assistant.json` | header, menus, banners, tab titles; the AI assistant | every dashboard page |
| `projectShell.json` | the frame of a project | the pages of a project |
| `organizations.json` | kinds, roles, the organization chooser | the pages that show them |
| `feedbackComposer.json`, `pageGuide.json`, `contextHelp.json` | a dialog or panel that opens later | on demand: `components/on-demand.tsx` |
| `consoleGuide.json` | the page guide of the administration page | operators, on demand |
| `globalError.json` | `app/global-error.tsx`, which has no provider | that page only |

One file per area, named after it in camel case without dots (`billing.json`, `consoleUsers.json`); inside, one group per page or component. Keep `common` and `errors` small: every page downloads them. Text of the operator console never goes into a file a customer page uses.

A new file needs three things:

1. An import and an entry in `ENGLISH` in `lib/i18n/messages.ts`. The keys are typed from then on.
2. A segment that provides it (next section), or an `onDemand` component that brings it (`components/on-demand.tsx`, [example](i18n-extraction.md#where-a-text-goes-and-how-a-page-gets-it)).
3. Notes for translators in `apps/admin-ui/messages-notes/<namespace>.json` (see "Catalogs"): what a placeholder holds, verb or noun, where a label sits, how much room it has. Skip what the English text already says.

### Giving a segment its namespaces

A page downloads the root's namespaces (`ROOT_NAMESPACES`) and those its layouts name, nothing else:

```tsx
// app/dashboard/billing/layout.tsx: a server component
import { SegmentMessages } from '@/components/segment-messages';

export default function BillingLayout({ children }: { children: React.ReactNode }) {
  return <SegmentMessages namespaces={['billing']}>{children}</SegmentMessages>;
}
```

- Layouts add up: a page under two of them has the namespaces of both. Name a namespace once, in the lowest layout that covers every page reading it.
- Write the list as a literal array of strings: the test reads it from the source.
- No `layout.tsx` there yet: add one like the above. It changes no markup.
- The layout is a client component: `git mv` it to a component, and write a server layout around it, like `app/dashboard/layout.tsx` with `components/dashboard-shell.tsx`. The shell then reads the messages too.
- `lib/__tests__/i18n-segments.test.ts` follows the imports of every page and fails when a page reads a namespace nobody gives it, or a layout gives one nobody reads. Without it the first mistake compiles and shows an empty text in production. It understands `useTranslations('literal')` only, so never compute the namespace.
- Never import a value from `lib/i18n/messages.ts` or a catalog in a client component: it ships every catalog. `import type` is fine.

### Reading a message

In a component, client or not async:

```tsx
const t = useTranslations('auth.login');
<Button>{loading ? t('submitting') : t('submit')}</Button>
<Input placeholder={t('captcha.placeholder')} aria-label={t('captcha.label', { question })} />
```

In an async server component, and for page titles:

```tsx
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.login.meta');
  return { title: t('title'), description: t('description') };
}
```

`metadata` constants with text become this. The root layout adds "| basefyio".

- Call `useTranslations` at the top of the component, before any early `return`. For a second group make a second one (`tShared`, `tErrors`); do not write long paths. The lint recognizes any name made this way.
- Toasts, `confirm` dialogs and validation messages are read where they happen: `toast.success(t('toast.codeSent'))`. Do not add `t` to the dependencies of an effect that must not run again.
- **Constants and tables outside a component** hold keys, not text: `const RULES = ['length', 'number'] as const` and `` t(`rules.${rule}`) ``. The key must have a literal type, or it does not compile. Use the key, not the text, as React `key`.
- **Helpers in `lib`** return a key, typed from the catalog (`keyof AppMessages['auth']['login']['notice']`, see `lib/session-end.ts`), or take the translator: `Translator<'auth.login'>` from `lib/i18n/translator.ts`. Logic never compares translated text.
- An `Error` thrown to be shown carries a translated text: `throw new Error(t('error.invalidResponse'))`.

### Messages

Keys are named after the role, not the words: `login.submit`, `error.locked`. The same English word in two roles gets two keys; the same thing named in several places of one area is one key in its `shared` group.

One message is one whole sentence, or several that belong together. Never join pieces, change the case of a letter or add an ending in code.

```json
"noAccount": "Don't have an account? <link>Sign up</link>",
"triesLeft": "{count, plural, one {Wrong password. # try left.} other {Wrong password. # tries left.}}",
"acceptFirst": "{providers, select, both {Continue with Google or GitHub.} google {Continue with Google.} other {Continue with GitHub.}}"
```

```tsx
t.rich('noAccount', { link: (words) => <Link href="/signup">{words}</Link> })
t('triesLeft', { count })
```

- Links, emphasis and code inside a sentence are tags with `t.rich`. A tag and an argument need different names. The spaces around a tag belong to the message.
- Counts are ICU plurals, never `n === 1 ? … : …`. Pass the number itself. `#` and `{n, number}` print it in the reader's format, with a separator from 1,000 on: check that the English printed one before.
- A sentence with variants is a `select` with the whole sentence in each branch. A condition in code picks between whole messages.
- A single apostrophe next to a brace quotes it: write `''{name}''` or `’`. Elsewhere (`Don't`) it is fine.
- A command, a file name or a user's value inside a sentence is an argument: `Run <code>{command}</code> again`.

### Errors from the server

```tsx
const tErrors = useTranslations('errors');
toast.error(errorText(err, tErrors, { fallback: t('error.failed') }));
```

`errorText` (`lib/i18n/error-text.ts`) replaces `err.message || 'Failed …'` and `friendlyError(err)`. An error whose `code` is a key of `errors.json` or `serverErrors.json` shows that message; a refused form (`details.fields`) the sentences of its broken rules; any other shows the server's English text; one without a text shows `fallback`. When the answer has both, a message with `{reason}` quotes the translated rules (`DOCUMENT_NOT_VALID`).

- `errors.json` is on every page: the sentences of the request layer and of the sign-in pages. **`serverErrors.json`** holds the codes of everything else. No page carries it: `components/server-error-texts.tsx` registers its download, and `lib/api.ts` waits for it (at most 1.5 s, once) before it reports the first refused request. Without it the English text is shown. Do not name it in a segment's namespaces.

- To translate a server error, give it a code ("Error codes") and add the `code` to `serverErrors.json` with exactly the text the API sends. `api-error-lint` compares the two. Where the page decides the wording, use a `select` and pass `values: { form: 'signup' }`.
- The numbers and strings in the error's `details` are arguments of the message (`{retryAfterSeconds, number}`). If one is missing, the server's text is shown.
- A list of ids in `details` (`changed: ['name', 'tags']`) is an argument too: the message `<CODE>_ITEM` names one `{item}`, the names are joined with commas (`PROJECT_EDIT_CONFLICT`). A list of records is put into words by the page, with the helper that already names them, and passed as `values`: `overLimitValues(err, t)` for the `{limits}` of `over_plan_limits` and `over_free_limits`.
- The translated sentence keeps every value of the English one. A value the message cannot show yet goes into `details` first.
- Conditions test `err.code` or `err.status`, never the text on screen. A condition that is drawn later is decided where the error is caught and stored beside the text (`sourceFailureOf` in `lib/migration-console.ts`).
- **Sign-in pages** call `errorText(authRefusal(err), …)` and compare `authRefusal(err).code` (`lib/i18n/auth-refusal.ts`). It also understands an API from before the error codes, by its sentences: the table marked `LEGACY_SERVER_TEXT`, to be deleted once every running API sends codes. A new code needs no entry there. Of a validation answer with several messages the first is shown.
- The sentences `lib/api.ts` writes itself (no connection, timeout) are listed in `error-text.ts`; a test compares the two.

### Texts of the API that are no error

The API keeps its English text and adds what it says as `code` and `params`; the dashboard writes its own text and falls back to the English one.

- **Advisor findings**: `advisorRules.json`, by `ruleId` (`lib/i18n/advisor-text.ts`). A new rule needs `params` in `advisor-rules.ts` and an entry here; `i18n-advisor-text.test.ts` compares every variant with the API's English, letter for letter.
- **Lines of imports, migrations, restores, exports, backup checks and custom domains**: `serverTexts.json`, by code (`useServerTexts()`). The API finds the code from the finished line (`apps/platform-api/src/common/text-codes/texts.ts`), so stored logs have one too. A new or changed line goes into `texts.ts` and the catalog; `texts.spec.ts` reads the services and fails on a line without a code. The catalog is large and rarely needed: it is no segment namespace but downloaded by the first component that shows such a line.
- **Lines of the operator console** (platform alerts, disk report, capacity advice, automatic incidents, failed campaign steps): the same catalog and `useServerTexts().line(text, answer.textCodes)`. The templates are a table of their own, `apps/platform-api/src/common/text-codes/console-texts.ts`; `console-texts.spec.ts` reads the API and fails on an alert without a code. An answer gets its codes when it is read, so stored alerts have them too.
- **Lines of one screen** (branch setup and copy, the change plan and notes of a blueprint, recovery progress, flow and function runs, embeddings, the SQL check of the assistant, ROOT alerts, function signals, probe results, traffic sources): the same catalog. The templates are in `apps/platform-api/src/common/text-codes/screen-texts.ts`, the readers and the helpers that put a code beside a text (`codeBeside()`) in `screen-text-codes.ts`. Add the code where the answer is built, never where the text is stored: rows from before then have it too. `screen-texts.spec.ts` checks the readers.
- **Activity log rows**: `serverTexts.json` too (`useActivityText()`). `GET /projects/:id/activity` and the live event add `titleCode` and `detailCode`, found from the stored English when a row is read (`apps/platform-api/src/common/text-codes/activity-texts.ts`), so old rows have them and writers stay plain English. A new or reworded title or detail goes into `activity-texts.ts` (keep the old wording, rows with it exist) and the catalog; `activity-texts.spec.ts` walks every writer and fails on a sentence without a code. What is shown as it is (SQL, names, file names, database messages) is its `LEFT` list. The English interface shows the stored text. Search and the CSV export run on the stored English in every language.
- Translate where a line is shown, on a copy (`serverTexts.report(progress)`). What is stored, sent back or read by code stays English.
- A param that is a name ending in `Bytes` is formatted as a size, an ISO date as a date (`lib/i18n/server-values.ts`).

### Never in a catalog

Code, SQL, commands, table, column and role names, file names, URLs, e-mail addresses (sample ones too), `123456` and `********`, language names, plan names and other text from the API, and `basefyio` on its own. Inside a sentence the product is always `basefyio`. Where the lint counts one of these, opt out with the reason, on a line of its own above.

### Checking a change

```
node scripts/i18n-lint.mjs --bucket app-dashboard --list --path 'apps/admin-ui/app/dashboard/billing/**'
node scripts/i18n-lint.mjs --update-baseline
node scripts/i18n-verify.mjs
cd apps/admin-ui && npx tsc --noEmit && npm test
```

The lint does not see text in constants, helpers, maps and other calls ("Limits" above): read the whole file, and what it imports. When a folder is done, look at it in the pseudo-locale ("Running it locally"), at 390 and 1280 px, with its dialogs, errors, empty and busy states. Text without brackets was missed, except the server's. Text cut off or outside its box needs room to wrap; the English page must not change.

Delete `messages/en-XA` before `next build`, or it ends up in the server's bundle. `next dev` may write an `AGENTS.md` into the app: do not commit it.

## Website

`apps/website` serves three hosts and all of its languages from one build. `I18N_SITE_LOCALES` (for example `en,tr`) is read when the server starts; without it only English is on and nothing below is visible. Give every deployment the same five `I18N_*_LOCALES` variables: the language cookie is shared by all hosts, and so is the time zone hint of the dashboard and the console. The lists may differ from each other.

**Addresses.** Every language is served at the same address; the reader's preference decides, never the address. `ADDRESS_MODE` in `src/lib/i18n/href.ts` says so: it is `"plain"`. `src/lib/i18n/routing.ts` makes the decision and applies the host rules; `src/middleware.ts` turns it into a response and passes the language on in `x-bf-locale` and `x-bf-locale-source`.

| Request | Answer |
| --- | --- |
| Any page | Rendered in place in the negotiated language: `bf_locale` cookie, country, `Accept-Language`, English |
| `/en/…` | 308 to the address without a prefix |
| Prefix of any other language (`/tr/…`), switched on or not | 307 to the address without a prefix |
| `/design`, `/kvkk` | One language, never negotiated |

A `fetch` from an open page gets the same language as the page, so a client-side navigation stays in it. The language menu writes `bf_locale` and loads the current address again: the root layout holds `<html lang>`, so a new language needs a new document. From a page in one language it goes to the home page.

**Country.** The three hosts are behind Cloudflare, which sends the visitor's country in `CF-IPCountry`. `localeForCountry()` of `@basefyio/i18n/countries` knows the language of a country, from the same table as the time zones, plus a short list of countries that lead to English. The country wins over the browser's language: a reader in Turkey with an English browser gets Turkish, one in the United States with a Turkish browser gets English, and the language menu overrides both for good. `XX` (unknown), `T1` (Tor), a country whose language is off and a country without one dominant language of ours (Canada, India, Switzerland) give none; then `Accept-Language` decides. The header is trusted for the language of the page and for nothing else: whoever reaches the server without Cloudflare can send any value, so never base access, prices, tax or consent on it. The dashboard and the console are not behind Cloudflare and use the browser's time zone instead (see "Dashboard"); the site neither reads nor writes `bf_tz_locale`.

**Links to the dashboard.** The dashboard does not see the country, so at a click on a link to its origin the site writes the language on screen into the session cookie `bf_site_locale` (`components/i18n/app-handover.tsx`, `src/lib/i18n/app-handover.ts`). The listener covers a click, Ctrl or Cmd click, the middle button and the keyboard. It does not see the browser's own menu ("Open in new tab"), a dragged or copied link, or a page without JavaScript; the dashboard then uses the browser's language. Code that goes to the dashboard without a link calls `handOverLanguage()` itself. Never put a language into the address.

**Crawlers.** The country counts only when the request names at least one language in `Accept-Language`, as every browser does. A crawler or a monitor sends no `Accept-Language` (or `*`) and no cookie, so it gets English from any country: all languages share one address, and the English page is the one to index. The canonical is the one address, and there is no hreflang and no second sitemap entry. Analytics events and the Google page view carry `page_language`, since the address does not tell.

**Caching.** Pages are `private, no-cache, must-revalidate`. That is what keeps them out of shared caches: Next.js overwrites the `Vary: Accept-Language, Cookie` of the middleware on rendered pages, so a cache cannot tell the languages apart. Do not put a shared cache in front of them. `scripts/cache-policy.test.mjs` fails when a page loses that header.

A browser's history does not ask the server: after a change of language, Back could show a page in the old one. `components/i18n/restored-language.tsx` loads such a page again, once. It acts only on a page restored from history, never on the document after a reload, so it cannot loop (`src/lib/i18n/restored-page.ts`).

**Prefixed mode.** With `ADDRESS_MODE = "prefixed"` every language but English has the registry's prefix (`/tr/pricing`, `docs.<apex>/tr/auth`, `status.<apex>/tr`). A page load without a prefix is redirected (307) to the negotiated language, a prefix is never redirected for language, and pages get hreflang links and one sitemap entry per language. Search engines can only list a translated page that has its own address, so this mode is kept and tested for the day translated pages should rank. It is a constant because the browser bundle and the server need the same answer. There is no `[locale]` folder: the prefix is taken off before rendering.

**Add a string.** See "Website: writing text" below.

**Add a page.** Nothing special: use `buildMetadata` with the English path, and it gets its canonical and `og:locale` (in prefixed mode hreflang too); list it in `src/app/sitemap.ts` once. A route folder or docs page must not be named like a language prefix (a test checks this). A page in one language goes into `EXCLUDED` in `src/lib/i18n/href.ts`.

**Links.** Always write the plain address. `Link`, `Button`, `NavLink` and `StatusPill` add what the address mode asks for (nothing in plain mode), also on absolute links to our own three hosts; elsewhere use `LocaleLink` or `LocaleAnchor` from `src/ui/locale-link.tsx`, and `localizeHref` for `router.push`. `npm run seo:check` rejects other imports of `next/link`, `<a href="/…">` and hand-written prefixes.

**English-only bodies.** `hasTranslation(kind, slug, locale)` in `src/lib/i18n/translations.ts` decides whether the body of a page exists in a language. It covers blog posts, releases, docs pages, the detail pages of `compare`, `guides`, `learn`, `integrations` and `use-cases`, job postings and their apply pages, and the legal pages (`/privacy`, `/terms`, `/subprocessors`, `/careers/privacy`). It answers from the generated list of translations ("Long content"). While it says no, a reader of another language gets the English body in the localized frame, marked `lang="en" dir="ltr"`, its canonical is the English address, and in prefixed mode it has no hreflang and no sitemap entry for that language. Index and marketing pages follow the catalogs. A new page with its own English body goes into `contentOf` and follows the three rules below. `llms.txt`, `llms-full.txt`, `feed.xml`, the Open Graph images and the `.md` twins are English only.

- **Marking.** `lang="en"` sits on text that really is English and on nothing else, or a screen reader reads Turkish with an English voice. Spread `bodyLanguage(path)` (or `recordLanguage()` for the titles in a list) on the element of the record text itself, not on a container that also holds the template's headings and buttons; primitives take it as `language`, `titleLanguage`, `listLanguage` or `captionLanguage`. The built-in words of a primitive that can sit inside an English body ("Copy", "Note") mark themselves with `frameText(locale)`. All of these are empty objects on an English page, so its markup carries no mark.
- **Notice.** `<EnglishOnlyNotice />` goes above the body: one line in the reader's language, nothing in English and nothing once the body is translated. It marks itself, so it may stand inside an element marked as English. Two pages carry none: a job's apply page (the form is translated, only the posting's title and meta line are English) and `/careers/privacy` while it is English (its own introduction names its languages). A page that sees that the text it got is English passes `always`.
- **Head.** While `hasTranslation` says no, everything in `<head>` and in the JSON-LD is the English source, as the canonical is the English address; only the visible frame follows the reader. Once it says yes, all of it follows. A list that names a catalog page uses `getPageTranslations(kind, slug, namespace)`. The middleware passes the answer on in `x-bf-content-locale` (`contentLocale` of `getSiteLocale()`). Catalog text for a title, a description or JSON-LD on such a page comes from `getHeadTranslations(namespace)`, never from `getTranslations`; a breadcrumb item has a `schemaName` beside its visible `name`. The title of a "not found" answer has no body and follows the reader.

**Dates and numbers** follow the language of the page. Dates and times come from `src/lib/i18n/dates.ts`, numbers, prices, rates and percentages from `src/lib/i18n/numbers.ts`; both take the locale (`useLocale()`, or `getLocale()` in an async component) and are light enough for the browser. English is not one style there: each helper or style keeps what its places have always printed (month first in the blog, day first on the status page, "2000" without a separator in a form message), so pick the one that prints the English you want. Prices stay US dollars. Unit words ("GB", "ms", "min") stay beside the figure. Numbers in a message are best passed as numbers (`{n, number}`, `#`). JSON-LD dates and prices and `<time dateTime>` keep the machine format. `src/lib/i18n/dates.test.ts` fails on a formatter fixed to `"en-US"` or `"en-GB"` anywhere else but in the English phrases of `lib/content/plan-facts.ts`, which the records use. **Tabs that remember a choice** (`syncKey`) store `syncId`, an id, not the label, which is translated. **Meta `keywords`** stay English in every language by decision: search engines ignore them.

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
| `legal.json`, `startupGuide.json` | the legal pages, the startup database guide: long pages, shown in a language only when all of their messages are translated |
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

## E-mails

The text of the platform's e-mails to people is in `apps/platform-api/messages/en/<namespace>.json`, with notes in `messages-notes/`; the rules under "Messages" apply. The HTML stays in `src/modules/email/templates`. The build copies the catalogs to `dist/messages`, and `scripts/check-mail-catalogs.mjs` fails it when they cannot be loaded from there. A text that is missing or broken in a language is sent in English and logged once.

**Not in catalogs, always English:** mails to our own inboxes (feedback, applications, inquiries, alerts, the Stripe summary). Mails a customer's project sends to its own users have their own templates and are not part of this.

**Which language.** `EmailService.languageFor(to, recipient)` is the only place that decides. The first one that is switched on for e-mail counts: a language stated for this mail (`locale`), the recipient's `User.locale` (by `userId`, otherwise by address), the one stored with the invitation, subscription or application (`storedLocale`), English. With `en,tr` switched on, a page in French and an account in Turkish give Turkish. A send site only passes what it knows:

```ts
await this.email.sendStudentVerifyEmail(to, otp, { userId });
```

**Escaping.** A template gets plain data and escapes it once, where it inserts it: as a value of `t()`, or with `escapeHtml()` from `html-to-text.ts`, also in `href`. This holds for every mail, also those to our own inboxes and those of customer projects. Never escape before the template, it would show `&amp;amp;`. `raw()` is only for HTML the template wrote itself. Subjects are plain text; `EmailService` takes line breaks out of them. `mail-escaping.spec.ts` puts HTML into every text of every mail.

**Adding a mail**

1. Write the text in a catalog, and a note where it needs one. The subject and the plain text are messages too.
2. Write the template with `const t = mailText(locale, 'team.invite')`: `t(key, values)` for HTML (it escapes the values), `t.text(key, values)` for the subject. Dates, amounts and figures come from `mail-format.ts`.
3. Add a method with an optional `recipient` as its last argument to `EmailService`, or call `sendRendered(to, recipient, render)`. Fields added to a queue job are optional: older jobs are still in the queue.
4. Add the mail to `apps/platform-api/test/mail-scenarios.ts` and run `npm test -- src/modules/email`. It compares every English mail with its snapshot, builds each one in the pseudo-locale and fails on a message nobody uses.

**Kill switch:** `I18N_EMAIL_LOCALES`, a comma-separated list on every process that sends mail. Unset or `en` sends everything in English. Take a language out and restart the API to stop it; what is stored on accounts stays.

## Error codes

A refusal that a page shows carries a stable `code` next to its English `message`: `{ "statusCode": 401, "message": "Invalid credentials", "code": "INVALID_CREDENTIALS" }`. Pages translate by `code` ("Errors from the server"); scripts and older dashboards keep reading `message`.

- `UPPER_SNAKE_CASE`, named after the situation, not after the words or the endpoint. A published code is never renamed. Older lower-case codes stay as they are.
- One code, one meaning: when the person has to do something else, it is another code. The variable part of a sentence goes into `details` (`{ "provider": "GITHUB" }`), never into the code.
- A new code changes neither the status nor the message, and tells nothing the message does not: an unknown address and a wrong password have the same one.
- Write `throw new NotFoundException(coded('TABLE_NOT_FOUND', `Table "${table}" not found`, { table }))` (`apps/platform-api/src/common/errors/coded.ts`), and `codedBody(coded(…), { … })` when the body has fields of its own. The names in `details` are the arguments of the message in `serverErrors.json`; their values are plain strings and numbers. A text from a database or a provider goes into `details.reason` and is shown as it is. A word or sentence of our own is sent as an id (`{ "status": "processing" }`, letters, digits and underscores), and the message has a `select` on it with the whole sentence in each branch and an `other` for an id the dashboard does not know yet; the English `message` stays as it was. A permission is named by its label on the team screen.
- A code made with `coded()` is for the dashboard. The mobile API, the project's REST API, the Supabase Auth API and the embedder leave it out (`hasDashboardCode`), so their published codes do not change. A code that is part of one of those contracts is thrown as a plain object instead: `new BadRequestException({ code, message, details })`.
- `AllExceptionsFilter` passes on `code` and `details`, and sets `Retry-After` from `details.retryAfterSeconds` on 429 and 503. Those of the sign-in pages are in `apps/platform-api/src/common/errors/auth-errors.ts`; add new ones there and to `auth.error-codes.spec.ts`.
- Every rate limit is `RATE_LIMITED` (`rateLimited()`), with `retryAfterSeconds` when it is known.
- `node scripts/api-error-lint.mjs --list --module modules/storage` lists the texts without a code. It counts per module against `scripts/api-error-lint.baseline.json`; after the number went down run it with `--update-baseline`. It reads the syntax only: a text that reaches the exception through a variable counts as one without a code, unless the variable is called `refusal`, the name for a `CodedError`. A code whose catalog text says the same in other words is listed in `REWORDED` of its config, with the reason.
- Every answer of the request validation lists its broken rules in `details.fields`: `{ "field": "name", "code": "FIELD_TOO_SHORT", "params": { "min": 3 } }` (`common/pipes/field-errors.ts`). A rule with a text of its own has a code there only when it carries one in its `context`; one rule without a code makes the dashboard show the English messages.
- Messages of the request validation have a code of the whole answer only where the rule carries one in its `context` (the password rules, the terms), and only when every message of the answer has the same one. `PASSWORD_TOO_WEAK` names the broken rule in `details.rule`, and all of them in `details.rules`.
