# Home status card: shared rules

Both apps follow these rules. The layout may differ per platform; the text and the decisions may not. Each rule names
the fixture in `fixtures/` that the unit tests of both apps read. Change the rule, the fixture and both apps together.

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
