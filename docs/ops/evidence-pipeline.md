# Evidence pipeline

The site and the docs never show product output that a person typed by hand. Every response
shown next to a code sample is recorded from a real request, and every dashboard screenshot is
captured by a script. Nothing under `apps/website/content/evidence/` is edited by hand: a
change there is made by changing a request definition and recording again.

## Add a request definition

One JSON file per example in `scripts/evidence/requests/`, named `<id>.json`:

```json
{
  "id": "rest-select-books",
  "title": "Read the first three books",
  "source": "GET /api/rest/v1/{table}",
  "expectStatus": 200,
  "mutates": false,
  "request": {
    "method": "GET",
    "path": "/rest/v1/books",
    "query": { "select": "id,title", "limit": "3" },
    "headers": { "apikey": "<anon-key>" },
    "body": null
  },
  "display": {
    "curl": "auto",
    "basefyio-js": "const { data } = await basefyio.from('books').select('id, title').limit(3);"
  }
}
```

- `path` is relative to `<project-url>`, which is the API base (`https://api.basefyio.com/api`).
- Placeholders in headers, query and body: `<anon-key>`, `<service-key>`, `<user-jwt>`. They
  are replaced by the real value when the request is sent, and never in what readers see.
- `display.curl: "auto"` builds the curl command from the request. `display.basefyio-js` is code
  you write; it is shown with the response, so keep it equal to what the request does.
- `expectStatus` defaults to "any 2xx". Set it for an error example (for instance 400 for an
  unknown table). A response with another status is never written.
- A request that is not GET or HEAD, or has `"mutates": true`, runs only with `--allow-writes`
  and only against the seeded demo project.

## Record

Run from the repository root, with Node 20 or newer and no installs:

```bash
export BASEFYIO_API_URL=https://api.basefyio.com      # origin; "/api" is added
export BASEFYIO_ANON_KEY=...                           # the demo project's anon key
export BASEFYIO_PROJECT_ID=...                         # optional; redacted wherever it shows up
export BASEFYIO_SERVICE_KEY=...                        # only for definitions using <service-key>
export BASEFYIO_USER_JWT=...                           # only for definitions using <user-jwt>
export BASEFYIO_EVIDENCE_REDACT=value1,value2          # optional extra values to scrub

node scripts/evidence/record.mjs                       # all definitions
node scripts/evidence/record.mjs --only rest-select-books
node scripts/evidence/record.mjs --dry-run             # sends, prints, writes nothing
node scripts/evidence/record.mjs --check               # see below
```

Other options: `--requests <dir>`, `--out <dir>` (defaults: `scripts/evidence/requests`,
`apps/website/content/evidence`), `--pace <ms>` (pause between requests, default 600),
`--allow-writes`. Credentials come only from the environment; they are never written to disk,
logged or echoed. Requests run one after another with a pause, no retries.

Each output file holds: `id`, `title`, `request` and `display` (placeholders only), `response`
(`status`, allow-listed `headers`, `body`), `recordedAt`, `platformVersion` and
`platformVersionSource` (read from `GET /api/health`; falls back to
`apps/platform-api/package.json` and says so), and `source`.

## What is redacted

Headers are an allow-list: `content-type`, `content-range`, `x-max-rows`, `cache-control`,
`preference-applied`, `retry-after`, `location`. Everything else (`set-cookie`,
`authorization`, `server`, ...) is dropped.

In headers and body (keys and values), these are replaced:

- every supplied secret, also URL-encoded, JSON-escaped, base64 (all three alignments, so a Basic-auth header is covered) and hex: `<anon-key>`, `<service-key>`, `<user-jwt>`
- the API URL and host, and the project id: `<project-url>`, `<project-host>`, `<project-id>`
- JWT-shaped strings (`<jwt>`), platform key shapes (`<api-key>`), connection strings
- e-mail addresses that are not `@example.com` (become `redacted@example.com`)
- IP addresses and internal host names (`*.svc`, `*.cluster.local`, `localhost`, old internal names)

Then a last gate scans the finished file. If a secret, a run of 12 or more of its characters,
or any of the shapes above is still present, the recorder writes nothing and exits 1. It also
refuses a response above 64 KiB and a status that is not the expected one. A redaction that
fires is reported by kind and count, never by value: a response that needed redaction usually
means the demo data is wrong, so fix the data.

## `--check`

Sends every request again and compares it with the stored file: the status and the set of key
paths of the body must match. Values (ids, timestamps, row counts) may differ. It also fails if
the stored request or display forms no longer equal the definition. It writes nothing and exits
1 on any mismatch. `--check` and `--dry-run` never send a mutating request (not GET/HEAD, or
`"mutates": true`), even with `--allow-writes`: such a definition is reported as `skipped`. Run it in CI or before a release; re-record on purpose when the API changes.

## Screenshots

```bash
export E2E_BASE_URL=https://app.basefyio.com
export E2E_EMAIL=... E2E_PASSWORD=...        # the e2e account (see e2e/README.md)
export E2E_PROJECT_ID=...                    # the seeded demo project (mandatory for the demo project)
(cd e2e && npm ci && npm run install:browsers)   # once; uses the e2e package's Playwright
node scripts/evidence/screenshots.mjs --out <folder> [--only tables,sql] [--themes light,dark]
```

Routes come from `scripts/evidence/screenshot-routes.json`. The script signs in, opens each
route, and writes `<name>-light.png` and `<name>-dark.png` at 1440x900, device scale factor 2,
plus `manifest.json` (route, theme, viewport, capturedAt, platform version). Nothing is blurred
or masked. A page that shows an e-mail address (other than `@example.com`), a key, a JWT, a
connection string, an IP address (v4 or v6), an internal host name, the run's own project id or API host, or a long token-like string that is not on the allow-list is
not saved and the run exits 1. The allow-list is a JSON array of exact strings
(`--allow <file>`) or `EVIDENCE_ALLOW_TEXT` (comma separated). Allow only seeded demo values.
Note that the project overview shows the project's anon key; capture it only for the demo
project, and rotate the key if it is ever published.

Seeding the demo project is described in `scripts/evidence/SEEDING.md`.

The page scan reads every frame, open shadow roots and ::before/::after content. A page with a canvas, or a frame from another origin, is refused because its pixels cannot be scanned.

### Site screenshots (`shots.mjs`)

The marketing site's product shots (`apps/website/public/shots/`) come from a second script:

```bash
export E2E_EMAIL=... E2E_PASSWORD=...        # the e2e account; the fixture project e2e-nav-v2
node scripts/evidence/shots.mjs [--out apps/website/public/shots] [--themes light,dark]
```

It needs `e2e/` (Playwright) and `apps/website/` (sharp) installed. It opens the project
overview, the table editor (one table selected) and the SQL editor (one `select` on
`information_schema` run), closes the assistant panel, and captures only the top 1440x660 of a
1440x900 page at scale 2: the sidebar's API key card sits below that line. The scan reads only
the text drawn inside the captured area, with the same rules as above; any hit refuses the
capture and the run exits 1. Output: `<name>-<theme>.webp` at 2208px wide (about 60 KB each)
and `manifest.json` with size, capture time and platform version, which the site prints under
each shot. Read-only: nothing is created, changed or deleted.

So that captures read alike wherever and whenever they run: the browser's time zone is UTC, the
notification list is answered empty (no unread number on the bell; nothing is marked read), and
animations are stopped (the logo's blinking underscore is always drawn). A page is captured only
once it has finished loading (no request in flight, no spinner or skeleton for two seconds); it is
tried three times and refused after that.

### Screenshots in other languages

```bash
node scripts/evidence/shots.mjs --locales tr,de --out <folder>
node scripts/evidence/shots-sync.mjs <folder> apps/website/public/shots
```

The dashboard is opened with the `bf_locale` cookie (and the account's saved language is neither
read into the page nor changed). English files stay at the top of `public/shots`, listed in the
manifest's `shots`; another language goes to `public/shots/<locale>/`, listed in
`localized.<locale>`. A page whose `<html lang>` is not the asked language is refused. That check
cannot tell a half translated page, so capture a language only after the dashboard is translated
into it and switched on (`I18N_APP_LOCALES`), and look at the pictures. The site shows a visitor the
capture in their language when both themes of it exist, and the English one otherwise; the
"Captured from the dashboard, v..." line is translated either way and names the picture shown.

## Tests and known limits

Unit tests (use the file form; the directory form fails on Node 26):
`node --test scripts/evidence/test/redact.test.mjs scripts/evidence/test/shots-locales.test.mjs`.

- A recorded file is kept as is when a re-record returns an identical document (only `recordedAt`
  differs). Response headers such as `content-range` and body key order follow the server, so a
  data change still produces a diff.
- Besides shapes and the supplied secrets (plain, percent-, base64-, base64url- and hex-encoded,
  split or reversed), a string value under a key named like a credential (`password`, `secret`,
  `*token`, `apikey`, `authorization`, `cookie`) is replaced by `<redacted>`.
- Not covered: a fragment of a key shorter than 12 characters (for example the first 10
  characters quoted in an error message) is not detected; a closed shadow root cannot be read by
  the screenshot scan; text in an image is never read. Review new evidence files before commit.


## Website screenshots: the demo account and the automatic refresh

The home page hero is a feature slider of real captures of the dashboard (table editor, SQL editor,
REST API, auth providers, storage, realtime, backup and export, branches, advisors) of a
sample project, `todo-app`, owned by a demo account with a person-like name (never the e2e account:
its test names must not appear). `scripts/evidence/seed-demo.mjs` creates the project and its seven
sample todos once. `scripts/evidence/shots.mjs` captures with `SHOTS_EMAIL`, `SHOTS_PASSWORD` and
`SHOTS_PROJECT`; the manifest then says `"source": "demo"`, and only then does the hero use the
pictures (`heroShotsReady()` in `apps/website/src/lib/shots.ts`). A capture of the e2e fixture
says `"source": "fixture"` and never reaches the home page.

`.github/workflows/marketing-shots.yml` runs every four hours (and on demand) with the repository
secrets `E2E_EMAIL` and `E2E_PASSWORD` (the account is named like a person, `John Mercer`, and owns `todo-app`). It captures the live dashboard,
`shots-sync.mjs` replaces only the pictures that changed by pixels (more than 0.5 % of the picture, or of its header alone), and the job commits them to
`development`; they reach the live site with the next release. The four-hourly run captures English
only. Other languages are captured weekly (Monday 03:47 UTC) for the repository variable
`SHOTS_LOCALES`, or on demand (the workflow's `locales` input), to keep the history small.

### The hero slider

`ROUTES` in `shots.mjs` lists the pages; the slides (title, caption, alt text) live in `SLIDES` in
`apps/website/src/components/home/hero.tsx`, and a slide shows only when `hasShot()` finds both
themes in the manifest. `heroShotsReady()` still needs only `tables`, `sql` and `rest`; without the
demo manifest the hero keeps its three drawn windows. To add a slide: add the route (with a
`prepare` step if the page needs a click or a scroll), add the `ShotName`, add the slide, capture.
Iterate with `--only auth --out <scratch dir>` and look at the picture before committing: a page
that shows an e-mail address, a key, a host name or the project id is refused by the scan, so the
capture picks another tab or scrolls past it (the auth slide shows the Providers tab, the users
list is never published; the Connection page is not used because it prints the connection string).
`seed-demo.mjs` also creates the `uploads` bucket with three small files and switches realtime on
for `todos`, only inside `todo-app`, and never deletes anything. The capture sets the changelog
"last seen" marker, so the changelog button has no unread dot.
