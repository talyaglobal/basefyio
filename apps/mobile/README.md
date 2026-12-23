# basefyio mobile apps

Two native apps that show the same things in the same words: iOS in SwiftUI, Android in Jetpack Compose. So far they
have the sign-in, Home, the project screen, the inbox and the account; Usage is a placeholder. They share no code; what they share is in this
folder.

| Path | Contents |
|---|---|
| `ios/`, `android/` | The apps. How to build, run and test each: [ios/README.md](ios/README.md), [android/README.md](android/README.md) |
| `messages/<locale>/<namespace>.json` | All user-facing text. English is the source |
| `messages-notes/<namespace>.json` | Notes for translators |
| `scripts/build-strings.mjs` | Turns the messages into the String Catalog, `Strings.swift` and `strings.xml` |
| `SPEC.md` | Rules that both apps follow, and the visual rules |
| `fixtures/` | Test cases for those rules, read by the unit tests of both apps. `demo/` is the data of the demo mode |
| `licenses/` | Licences of the bundled fonts |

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

## Demo mode

Debug builds can show the signed-in app without a server. Everything comes from `fixtures/demo/demo.json`, with a fixed
clock, so screenshots are the same every time. Marking as read, waking up and putting to sleep work until the app ends.
Release builds contain neither the data nor the code; both workflows check that.

| | |
|---|---|
| iOS | Launch arguments `-demo data` |
| Android | `adb shell am start -S -n com.basefyio.app/.MainActivity -e demo data` |

`data` is a team with projects in every state and a second one without projects; `empty` only the second; `failed` cannot load
anything but the platform status; `stale` loads once and fails afterwards.

## Fonts

Manrope SemiBold and Source Code Pro Medium, both under the SIL Open Font License, unchanged. Their names come from
`tokens.json` through `native-tokens.mjs`.

## Colours and radii

The apps get a short list of semantic colours, not the whole web palette. The list, and the variable of `tokens.json`
behind each name, is in `packages/ui/scripts/native-tokens.mjs`; add a colour there when a screen needs it. The launch
screen, the iOS accent colour and the ground of the Android launcher icon come from the same source.

## Accessibility identifiers

The same on both platforms, for UI tests that run on either. Do not rename one on one platform only.

| Identifier | Element |
|---|---|
| `tab.home`, `tab.inbox`, `tab.usage`, `tab.account` | The four tabs. On iOS SwiftUI drops them after a page was opened and closed; use the label then |
| `home.status.card` | The status card |
| `home.status.overall` | The overall line |
| `home.status.updated` | "Updated …" |
| `home.status.component.<probe>` | One component, for example `home.status.component.api` |
| `home.status.loadFailed` | "Could not load status" |
| `home.status.refreshFailed` | "Could not refresh" |
| `home.status.retry` | Retry, in either failure |
| `home.status.days`, `home.status.details` | The chart, and the row that opens the parts |
| `home.team`, `home.projects.count`, `home.unread` | The team, "7 projects", the unread alerts |
| `home.project.<slug>` | One project |
| `home.usage.<metric>`, `home.usage.plan`, `home.usage.toggle` | One meter, the plan, "Show all" |
| `home.loading`, `home.empty`, `home.loadFailed`, `home.retry` | Home without data |
| `stale.notice`, `stale.retry` | "Could not refresh" above data that is shown, and Retry |
| `project.name`, `project.state`, `project.wake`, `project.sleep`, `project.actionFailed` | The top of the project screen |
| `project.setup.<step>`, `project.setup.error` | One step, and the error of the server |
| `project.copySlug` | Copy the slug |
| `inbox.filter.<category>`, `inbox.filter.all` | The filter; the chosen one is "selected" |
| `inbox.group.<project id>`, `inbox.notice.<id>` | One group, one notice |
| `inbox.empty`, `inbox.loadFailed` | Inbox without notices |
| `signIn.title`, `signIn.signIn`, `signIn.createAccount` | The sign-in screen and its two buttons |
| `signIn.progress` | While the browser is open and while the session is fetched |
| `signIn.denied`, `signIn.failed`, `signIn.retry` | The messages of the sign-in, and Retry |
| `update.title`, `update.open` | "Update required" and its button |
| `account.name`, `account.email` | The user |
| `account.team.<id>` | One team; the selected one has the state "selected" |
| `account.loadFailed`, `account.retry` | "Could not load your account" and Retry |
| `account.signOut`, `account.signOutFailed`, `account.signOutRetry` | Sign out, "Could not sign out" and Retry |
| `account.signOutConfirm`, `account.signOutCancel` | The buttons of the question. Android only: iOS alerts are found by their text |
| `account.version` | "Version 0.1.0 (1)" |

## Values that are still missing

| Value | Where it goes | Until then |
|---|---|---|
| Apple Team ID | `DEVELOPMENT_TEAM` in `ios/project.yml`, and `MOBILE_IOS_APP_ID=<Team ID>.com.basefyio.app` on the dashboard | A release build cannot finish a sign-in |
| SHA-256 of the Android signing certificate | `MOBILE_ANDROID_CERT_SHA256`, with `MOBILE_ANDROID_PACKAGE=com.basefyio.app`, on the dashboard | A release build cannot finish a sign-in |
| Store pages | `AppConfig.storeURL` (iOS), `AppConfig.STORE_URL` (Android) | "Update required" has no button |

Debug builds do not need the first two: they use the custom scheme, which the dashboard offers only with
`MOBILE_CUSTOM_SCHEME_FALLBACK=true`. That switch is for local work and stays off in production.

## Not here yet

Usage, routes for notifications and for waking a project, push notifications, translations and the final icon. Store builds are not signed or uploaded.
