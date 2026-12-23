# basefyio mobile apps

Two native apps that show the same things in the same words: iOS in SwiftUI, Android in Jetpack Compose. So far they
have four tabs and one live screen, the platform status on Home. They share no code; what they share is in this folder.

| Path | Contents |
|---|---|
| `ios/`, `android/` | The apps. How to build, run and test each: [ios/README.md](ios/README.md), [android/README.md](android/README.md) |
| `messages/<locale>/<namespace>.json` | All user-facing text. English is the source |
| `messages-notes/<namespace>.json` | Notes for translators |
| `scripts/build-strings.mjs` | Turns the messages into the String Catalog, `Strings.swift` and `strings.xml` |
| `SPEC.md` | Rules of the status card that both apps follow |
| `fixtures/` | Test cases for those rules, read by the unit tests of both apps |

## Generated files

Edit the source, run the generator, commit both. Needs Node 20 or later and nothing to install; run from the repository
root.

| Source | Write | Check |
|---|---|---|
| `apps/mobile/messages` | `node apps/mobile/scripts/build-strings.mjs` | the same with `--check` |
| `packages/ui/tokens.json` | `node packages/ui/scripts/build-tokens.mjs` | the same with `--check` |

Both mobile workflows run both checks. A check fails when a generated file is stale. The text check also fails when a
key is not used in one of the apps, or when an app uses a key that does not exist; a key that only one app needs goes
into `ONLY_IN` in the script, with the reason. Tests of the text generator:
`node --test apps/mobile/scripts/build-strings.test.mjs`.

## Text

The catalogs have the format of the web apps (`docs/ops/i18n-guards.md`), so the same translation tools can work on
them. Only `en` exists. Whoever adds the first translation also adds `mobile` to `APPS` in `scripts/i18n-verify.mjs`.

- **Keys** are nested camelCase, named after the screen and the meaning, not the wording. `loadFailed` under `status` in
  `home.json` is `home.status.loadFailed` in the String Catalog, `Strings.homeStatusLoadFailed` in Swift and
  `StringsR.string.home_status_load_failed` in Kotlin.
- **Messages** are ICU: one message is one whole sentence, never joined from pieces.
- **Placeholders** are `{name}` and always text: format times, percentages and other numbers in code first. On Android
  they are positional, in the order of the English message, with the counted number of a plural first.
- **Plurals** are `{count, plural, one {# project} other {# projects}}`, at most one per message. `#` is written with the
  digit grouping of the language.
- **Refused by the script**, because the platforms cannot express them alike: `select` (use one key per case), `=0`
  branches, `offset`, tags, and `number`, `date` and `time` formats.
- A key without a translation shows the English text.
- The product name is not a message. It is `app_name` on Android and `CFBundleDisplayName` on iOS.

## Colours and radii

The apps get a short list of semantic colours, not the whole web palette. The list, and the variable of `tokens.json`
behind each name, is in `packages/ui/scripts/native-tokens.mjs`; add a colour there when a screen needs it. The launch
screen, the iOS accent colour and the ground of the Android launcher icon come from the same source.

## Accessibility identifiers

The same on both platforms, for UI tests that run on either. Do not rename one on one platform only.

| Identifier | Element |
|---|---|
| `tab.home`, `tab.inbox`, `tab.usage`, `tab.account` | The four tabs |
| `home.status.card` | The status card |
| `home.status.overall` | The overall line |
| `home.status.updated` | "Updated …" |
| `home.status.component.<probe>` | One component, for example `home.status.component.api` |
| `home.status.loadFailed` | "Could not load status" |
| `home.status.refreshFailed` | "Could not refresh" |
| `home.status.retry` | Retry, in either failure |
| `account.version` | "Version 0.1.0 (1)" |

## Not here yet

Sign-in and everything behind it, push notifications, translations, the final icon, the brand fonts and the visual
design. Store builds are not signed or uploaded.
