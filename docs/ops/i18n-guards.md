# i18n guards

Automated checks that keep the interface translatable. English is the source language. Translations live only in catalogs, `apps/{admin-ui,website}/messages/<locale>/<namespace>.json`; the language list, negotiation, glossary and style guides live in `packages/i18n`.

## What runs

| Command | What it does | CI job |
| --- | --- | --- |
| `node scripts/i18n-lint.mjs` | Counts hardcoded user-visible text. The number only goes down. | Admin UI — typecheck |
| `node scripts/i18n-verify.mjs --structure-only` | Compares every translation with the English catalog. | Design guards |
| `node packages/i18n/scripts/build-zones.mjs --check-locales` | The time zone table matches its inputs. | Design guards |
| `node scripts/i18n/pseudo.mjs` | Builds the `en-XA` pseudo-locale from the English catalogs. | not run |

Tests: `node --test scripts/i18n-lint.test.mjs scripts/i18n-verify.test.mjs scripts/i18n/pseudo.test.mjs packages/i18n/test/i18n.test.mjs`.

## Hardcoded text: `i18n-lint`

It needs the `typescript` package of an app (`npm ci` in `apps/admin-ui`): without a parser, JSX text cannot be told from generics and comparisons. Everything else is plain Node 20.

It reports, in `apps/admin-ui/{app,components,lib,contexts}` and `apps/website/src`:

- `jsx-text`: text between tags.
- `jsx-expression`: strings an expression in JSX can evaluate to (`{busy ? 'Saving…' : 'Save'}`). Conditions and call arguments are not results.
- `attribute`: `placeholder`, `title`, `aria-label`, `alt`, `label`, `description`, `text`, `message`, `heading`.
- `toast`: the first argument of `toast(...)` and `toast.*(...)`.
- `field`: object fields named `label`, `title`, `description`, `placeholder`, `text`, `message`, `heading`.

It skips tests, code elements (`<code>`, `<pre>`, `<kbd>`), class names, ids, URLs, SQL and shell samples, strings made only of never-translate terms (the `error` list of `packages/i18n/glossary.json`), and everything inside `t(...)`, `t.rich(...)` or a function made by `useTranslations` / `getTranslations`.

### Buckets

A language is switched on for a surface only when its buckets are at zero.

| Bucket | Files |
| --- | --- |
| `site` | `apps/website/src`, without `/design` (internal) and `/kvkk` (a Turkish document) |
| `app-auth` | login, signup, password flows, `cli-authorize`, `unsubscribe`, the auth shell |
| `app-console` | `app/console`, `app/dashboard/admin`, `components/console`, `lib/decks`, components only the console imports |
| `app-lib` | the rest of `lib`, and `contexts` |
| `app-dashboard` | everything else in the dashboard |

`lib/tours/definitions` (the deliberate source of the tours) and the `%5Fmd` preview are not scanned. Globs live in `scripts/i18n-lint.config.mjs`.

### The ratchet

`scripts/i18n-lint.baseline.json` holds one count per file. The run fails when a bucket total rises, and also when any file differs from the baseline, so the baseline follows every drop. Text may move between files of one bucket. After moving text into a catalog:

```
node scripts/i18n-lint.mjs --update-baseline
```

It refuses to raise a bucket. `--force-raise <bucket>` does it on purpose; give the reason in the commit message. Once a folder is at zero, add its glob to `STRICT_PATHS`. After a merge conflict in the baseline, take either side and run the command again.

`--list` prints the strings, `--files` the count per file, `--bucket <name>` and `--path <glob>` narrow the run, `--json` prints everything.

### Opting out

The reason after `--` is mandatory.

```tsx
<span>Acme Corp</span> {/* i18n-lint-disable-line -- sample company name */}
// i18n-lint-disable-next-line -- sent to the log only
// i18n-lint-disable-file -- exported to the catalog by a script
```

### Limits

It favours precision, so zero does not prove that nothing is left. It does not see text in other fields and attributes (`confirmText`, `summary`, `desc`, `hint`, `caption`, `note`), in `setError('…')`, in `throw new Error('…')`, or strings returned from functions. Lone lower-case words in fields and attributes are taken for ids. The `en-XA` pseudo-locale shows those on screen.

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
