# Shared rules

Both apps follow these rules. The layout may differ per platform; the text and the decisions may not. Each rule names
the fixture in `fixtures/` that the unit tests of both apps read. Change the rule, the fixture and both apps together.

- Sections 1 to 5: the status card on Home
- Sections 6 to 10: session and sign-in
- Sections 11 to 16: Home, project and inbox
- Section 17: visual rules

# Home status card

Source: `GET https://api.basefyio.com/api/platform-status/public`, no sign-in.

## 1. Reading the answer (`status-decoding.json`, `platform-status.json`)

Installed apps outlive server changes, so reading is lenient.

- A state is `operational`, `degraded`, `down` or `unknown`, matched exactly. Anything else, or nothing, is `unknown`.
- A component needs a `probe` (its identifier); without one it is skipped. A missing or blank `label` shows the identifier.
- A field that is missing or has the wrong type counts as not there. It never fails the whole answer.
- An answer with neither `overall` nor a `components` list is not a status: the load has failed.

## 2. Overall line (`overall.json`)

The line follows the server's `overall` alone. The apps never work it out from the components, because the server also
counts parts that the card does not list.

| State | Text |
|---|---|
| `operational` | All systems operational |
| `degraded` | Some systems degraded |
| `down` | Some systems down |
| `unknown` | Status unknown |

## 3. Updated line (`updated-time.json`)

"Updated <time>" shows `generatedAt` as a short time of day in the device's language, time zone and 12/24-hour setting.
Without a readable `generatedAt` there is no line.

## 4. Components (`availability.json`)

- In the order of the answer: label, state as an icon and a text (never colour alone), 30-day availability.
- Availability has exactly two decimals and is rounded **down**: 99.978 is 99.97%, and 99.999 is never 100%.
- A missing value is a dash (—). Screen readers say "no data" instead.

## 5. Loading and failing (`refresh-rule.json`)

| On screen | Load running | Load fails |
|---|---|---|
| No data | "Loading status…" | "Could not load status" with Retry |
| Data | The data stays | The data stays, with the notice "Could not refresh" and Retry |

- The notice goes away when a load succeeds, not when one starts. Retry is disabled while a load runs.
- Only one load runs at a time. Asking again during a load starts nothing new.
- Home loads when it appears and has no data, so coming back after a failed first load tries again. With data, only
  pull to refresh and Retry load.

# Session and sign-in

The server side is described in the mobile API guide (`docs/reference/mobile-api.md`, on the branch of the mobile API
until that is merged). `session-rules.json` holds the scenarios of sections 6, 7, 8 and 10: the requests in order, what
each one carries, what is stored when it is sent, the answer, and what the app shows at the end. `api/` holds the
answers in the shape of the contract.

## 6. The session on the device

| Stored | Where | On sign-out |
|---|---|---|
| Refresh token | iOS: Keychain, this device only. Android: DataStore, encrypted with a Keystore key | Removed |
| Device id | The same | **Kept**, and sent with the next sign-in, so the device keeps its entry in the user's list |
| Selected team | iOS: user defaults. Android: the same store | Kept |

- The access token is only in memory. After a launch the first request therefore starts with a refresh.
- What the app shows follows from the session:

| State | Screen |
|---|---|
| Storage not read yet | Empty ground |
| No refresh token | Sign-in |
| Refresh token | The four tabs, at once; the account loads in the background |
| Version no longer served | "Update required", and nothing else |

- Storage that cannot be read right now is not a sign-out. The app stays on the empty ground and reads again when it
  comes to the front. A value that can never be read again counts as not there.

## 7. Requests and failures

Every request carries `X-Basefyio-Client`. Failures are told apart by status and `code`; an unknown code is a failure
like any other.

| Answer | What the app does |
|---|---|
| 401 on a request with an access token | Refreshes once, stores the refresh token of the answer, repeats the request. A second 401 is an ordinary failure |
| Refresh: 400 or 401 | The session is over: tokens removed, sign-in screen, **no message** |
| Refresh: anything else, or no network | An ordinary failure of the request. The user stays signed in |
| Refresh: success without a refresh token | The stored one stays |
| 426 on any request | "Update required". The session is kept |
| 429 with `Retry-After` | The app sends nothing to that route before that time (at most 5 minutes) and shows the same failure instead |
| Any other failure, or no network | The screen says so and offers Retry. Nothing is repeated by itself |

- However many requests get a 401 at the same time, one refresh runs and all of them use its result, also when it fails.
- A refresh runs to its end even when the screen that needed it is gone.

## 8. Signing in (`callback.json`, `sign-in-failures.json`)

"Sign in" and "Create account" do the same; the user chooses on the page.

| Step | Shows |
|---|---|
| Make a nonce: 32 random bytes, 64 lower-case hex characters. `POST /api/auth/mobile/start` | "Continue in the browser…" |
| Open `authorizeUrl` in the system browser sheet. There is no time limit: the user may have to confirm who they are | The same |
| The browser ends at the callback with `code`: `POST /api/auth/mobile/exchange` at once, a code lives 2 minutes | "Signing in…" |
| Session stored | The four tabs |

| Outcome | Shows |
|---|---|
| The user closes the browser | The two buttons again, no message |
| `error=access_denied` | `signIn.denied` and the two buttons |
| `error=account_locked` | `signIn.failed.accountLocked` and Retry |
| `error=too_many_attempts` | `signIn.failed.tooManyAttempts` and Retry |
| `error=wrong_account` | `signIn.failed.wrongAccount` and Retry |
| `error=no_sign_in_method` | `signIn.failed.noSignInMethod` and Retry |
| `error=session_not_created`, any other error, or neither code nor error | `signIn.failed.other` and Retry |
| `start` fails: no network / `rate_limited` / `unavailable` / anything else | `signIn.failed.offline` / `.busy` / `.unavailable` / `.other` and Retry |
| `exchange` fails, for whatever reason | `signIn.failed.other` and Retry. Retry starts again from the first step |

The callback is the https address `/mobile-callback` of the dashboard: scheme, host, port and path have to match, and an
address with a user name in it is refused. Any app can claim a custom scheme, so `basefyio://auth/callback` is accepted
in debug builds only. An address that is not the callback, or that no sign-in of this device waits for, is ignored.

## 9. The account (`bootstrap-decoding.json`, `minimum-version.json`, `selected-team.json`)

Loaded with `GET /api/mobile/v1/bootstrap` after a launch with a session and after a sign-in.

- Reading is lenient, as in section 1. Only the e-mail address of the user is required.
- A missing or blank name: the address stands alone. An unknown role is a member. A team without id or name is skipped.
- A feature is on only when its value is `true`.
- A `minimumVersions` entry above the version of the app has the effect of a 426. Versions are compared number by number;
  one that cannot be read is ignored.
- The selected team is the one the user chose last while they are in it, otherwise the first.
- While it loads: "Loading your account…". When it fails: "Could not load your account" with Retry. Sign out is there in
  either case.

## 10. Signing out

"Sign out" asks first, then sends `DELETE /api/mobile/v1/devices/<device id>`.

| Answer | What the app does |
|---|---|
| Success, also with `sessionEnded: false` (the session had ended before) | Signed out |
| 404 `device_not_found`; 401 that a refresh does not cure; the refresh ends the session | Signed out: the server does not know the session any more |
| 503, any other failure, no network | Still signed in: "Could not sign out" with Retry |

# Home, project and inbox

Home and the project screen follow sections 1 (lenient reading) and 5 (loading and failing) as well. Their data is also
loaded again when the screen appears and the data is older than a minute.

## 11. Numbers, ages and names (`byte-sizes.json`, `relative-time.json`, `project-states.json`)

- Bytes: base 1024, the largest unit up to TB that gives 1 or more, one decimal, rounded **down**, no decimal when it is
  zero. Digits and separators follow the language.
- Ages: under a minute, or in the future, "just now"; then minutes, hours and days, always rounded down; from seven days
  on the date.
- Percentages of a plan are whole and rounded down.

| Status of the server | Text |
|---|---|
| `ACTIVE` | Active |
| `PAUSED` | Asleep |
| `PROVISIONING` | Setting up |
| `FAILED` | Setup failed |
| `DEACTIVATED` | Deactivated |
| Anything else | As the server wrote it |

## 12. Home (`home-decoding.json`, `project-order.json`)

`GET /api/mobile/v1/home` and `/projects` for the selected team, together. If one fails, the load has failed.

From top to bottom:

1. The team. With more than one it opens the choice; it is the same selection as in Account.
2. The number of listed projects, one bar with a part per state, a legend with a number per state, and the unread critical
   alerts and warnings, which open the inbox. Deactivated projects are not counted here.
3. The projects: failed, setting up, active, asleep, unknown, then by name. A branch is directly below its project. Deactivated ones
   are not listed; a line below says how many there are.
4. Plan usage (section 13), when the answer has it. It has none for members who may not see billing.
5. Platform status (section 14).

| Situation | Shows |
|---|---|
| Loading, nothing loaded before | "Loading your projects…" |
| No projects | "No projects yet" and where to create one. **Never** a purchase or an upgrade |
| Failed, nothing loaded before | "Could not load your projects" with Retry. The platform status stays: it may explain the failure |
| Failed, with data | The data, and "Could not refresh, Updated 3 min ago" with Retry |

## 13. Plan usage (`usage-meters.json`)

- The fullest meter first, those without a limit last. Three are shown, the rest after "Show all".
- From 80% "Close to the limit", from 100% "Limit reached", each with an icon. A limit of zero is reached from the start.
- A metric this version does not know is skipped.
- Nothing here offers a larger plan.

## 14. Availability by day (`availability-strip.json`)

- Thirty bars up to the newest day in the answer. A bar is the part with the lowest availability on that day.
- The scale runs from 98% to 100%, because all days look the same on a scale from zero. It is labelled. A lower day is the
  shortest bar; a day without a measurement has none.
- The details list every part as in section 4.

## 15. Project

`GET /api/mobile/v1/projects/{id}`. From top to bottom: name, state and what the state means; the main action; the
setup steps while it is setting up or failed, with the error of the server; its newest notifications, up to three; its branches; details.

| State | Action |
|---|---|
| Active | "Put to sleep", which asks first |
| Asleep | "Wake up", at once |
| Any other | None |

- The actions are there only for those who can manage the project, and only when the app has a route for them. **The mobile API has none
  yet, so only the demo mode shows them.**
- After an action the project and the teams are loaded again. A failed one says so and changes nothing.
- Slug and project id can be copied.

## 16. Inbox (`inbox-groups.json`)

The mobile API has no notifications yet: without the demo mode the inbox says that they are not available. Planned shape:
`id`, `type`, `category`, `severity`, `projectId`, `projectName`, `title`, `message`, `createdAt`, `readAt`, `href`.

- One group per project, and "Team and account" for the rest. The group whose worst unread notice is most severe comes
  first, then the one with the newest notice. In a group the newest comes first.
- Reading a notice does not move its group until the inbox is loaded again.
- Critical and warning have an icon and a word. Info has only the icon; screen readers say the word.
- A filter for each category that has a notice, with the number of unread ones. An unknown category has no filter.
- A swipe marks a notice as read; screen readers get an action for it. It shows at once and is not undone when it fails.
- The number on the tab counts unread critical notices and warnings, not info.

# Visual rules

## 17. Colour, type and components

- **The stage** is the one saturated panel of a screen: the top of Home, of an active project and of the sign-in. In
  other states the project header has the tint of the state, so the state is visible before anything is read.
- **Gold** says "now" and nothing else: today in the availability chart, the running step of a setup, the caret on the
  sign-in. At most one per screen. It never stands for a warning; warnings have their own colour, icon and word.
- **Cobalt** is for the main action, the selection and data. States and severities always have an icon of their own shape and a word.
- **Type:** Manrope for titles and large numerals, the font of the system for text, Source Code Pro for slugs, ids and
  branch names. The files are the same in both apps (`licenses/`, `scripts/fonts.test.mjs`).
- **The logo:** on Home the mark, on the sign-in the name. The large mark behind it is part of the ground, tone on tone.
- Depth comes from tones and the materials of the platform: no gradients, glow or illustrations.
- Text may grow to the largest size. Only the text of the tab bar on Android stops at 1.3x, because four tabs share the width.

| Data | Component |
|---|---|
| Projects by state | One bar in parts, with a legend |
| Share of a limit | Meter with both numbers |
| Availability over 30 days | Bars on a labelled scale |
| Setup | One part per step, and the list of steps |
| State of a project | Icon and word; a chip on the project screen |
