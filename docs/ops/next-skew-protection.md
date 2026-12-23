# Next.js version skew protection (admin-ui and website)

A release must never break a tab that was opened before it. This page explains what breaks,
which fix was chosen, and how to check it on a staging build.

## The problem

A browser that loaded release A keeps running release A's JavaScript after release B is live.
On the next client-side navigation or lazy import it asks for `/_next/static/chunks/<hash>.js`
files that exist only in image A. The pods of image B answer 404, and the page shows
"Something went wrong" or a navigation fails until the user presses Ctrl-F5. The E2E suite saw
exactly this on `/dashboard/feedbacks` during the rolling deploy of 2026-12-07.

Blue/green releases make the switch atomic but do not solve this: once traffic moves to green,
every tab still running blue asks green for blue's chunks.

## Three layers

1. **Old chunks stay available** (the fix itself): every image carries the hashed static files
   of the builds before it.
2. **HTML is never cached across releases**: a reload always gets the current HTML.
3. **The client heals itself** when a chunk is still missing: one automatic reload of the same
   URL, or a small banner when the page has unsaved input.

### 1. Old chunks stay available: cumulative static assets

Options considered:

| Option | What it needs | Verdict |
|---|---|---|
| (a) Cumulative static assets in the image | Nothing new: the image build already pulls from GHCR | **Chosen** |
| (b) `assetPrefix` on an immutable per-build path of the CDN host, upload step in CI | An object store behind `cdn.basefyio.com` (R2 or S3 bucket), CI credentials, an upload step that must succeed before every release, and Cloudflare in the request path of every chunk | Rejected: a new (possibly paid) service and a new failure mode for every page load |
| (c) Next.js `deploymentId` | A platform that routes `?dpl=<id>` requests to the matching deployment (Vercel does; nginx ingress does not) | Rejected as the fix: without routing by deployment id it keeps nothing available. The useful half (hard navigation on a build mismatch) Next already does with the build id, which is now the commit sha |

How (a) works:

- `.github/workflows/build-app-images.yml` resolves the current
  `ghcr.io/talyaglobal/basefyio-{ui,website}:latest` (or the `previous_tag` input) to a digest
  and passes it as the `PREVIOUS_IMAGE` build argument, together with `BUILD_SHA` (the commit).
- The Dockerfile (`apps/admin-ui/Dockerfile`, `apps/website/Dockerfile`) has a `previous` stage
  `FROM ${PREVIOUS_IMAGE}`. After `npm run build` it copies the previous image's
  `/app/.next/static` aside and runs `scripts/merge-static-history.mjs`.
- The script reads `/_next/static/skew-history.json` from the previous image: a list of builds,
  newest first, each with its build id, build time and file list. It adds the new build, keeps a
  build when it is **among the last 5 builds or younger than 7 days** (whichever keeps more, hard
  cap 250 builds), and copies every file of a kept build that the new build does not have. Files
  of expired builds are not copied, so the image does not grow without bound.
- An image from before this change has no history file: its files are adopted as one `legacy`
  build dated at the first new build, so they also stay for 7 days / 5 builds.
- Without a previous image (first build, tag missing, local `docker build`) the history starts
  empty and the build goes on. The workflow prints a warning in that case.
- Because each image holds the history of the previous one, any pod of any recent image serves
  the chunks of the last builds: blue keeps serving them, green serves blue's, and a rollback to
  blue still serves what green handed out (blue holds everything before it; green's own chunks
  are lost on a rollback, which the client reload covers).

Knobs (environment of the merge step, rarely needed): `SKEW_KEEP_BUILDS` (5), `SKEW_KEEP_DAYS`
(7), `SKEW_MAX_BUILDS` (250). The cap must stay above the number of builds of one week: at 40 it kept only
about 35 hours when there were 25 to 30 builds a day (measured 2026-12-23). A build adds about 10 new files.

The merge script exists in `apps/admin-ui/scripts` and `apps/website/scripts` (both images build
from the repository root, but each build stage copies only its own app); `node --test scripts/merge-static-history.test.mjs` in apps/admin-ui
checks that both copies are identical and that a produced layout still holds the previous
build's chunks. CI runs it.

### 2. Cache headers

| Response | Cache-Control | Set by |
|---|---|---|
| HTML pages and RSC payloads (same paths, `RSC: 1` header) | `private, no-cache, must-revalidate` (dynamic website pages keep Next's `no-store`) | `headers()` in each `next.config` |
| `/_next/static/**` (content-hashed) | `public, max-age=31536000, immutable` | Next.js itself, not overridable |
| `/api/version` | `public, max-age=30, s-maxage=30` | the route |
| Other `/api/*` routes | their own | each route |
| website files with an extension, generated icons and social images | their own | Next.js / the route |

Before this change the dashboard's `/login` and `/signup` were sent with Next's default
`s-maxage=31536000` (prerendered pages); now every dashboard page is revalidated.

Ingress and CDN (checked 2026-12-07, report only, nothing changed): the ts_cluster ingresses
`projects/basefyio/apps/ui/ingress.yaml` and `apps/website/ingress.yaml` set only body size,
buffering and timeouts, no caching annotations, so nginx passes the app's headers through.
`app.basefyio.com`, `basefyio.com` and `docs.basefyio.com` answer without `cf-cache-status`,
so no Cloudflare cache sits in front of them today. If a Cloudflare proxy or cache rule is ever
added, it must respect origin headers and must not "cache everything" for HTML.

### 3. The client heals itself

`components/version-skew-guard.tsx` (both apps, mounted in the root layout) and
`lib/version-skew.ts` (pure detection, unit-tested in
`apps/admin-ui/lib/__tests__/version-skew.test.ts`):

- Detects `ChunkLoadError`, "Loading chunk … failed", "Loading CSS chunk", Turbopack's
  "Failed to load chunk", "Failed to fetch dynamically imported module" (and the Firefox and
  Safari wording), "Failed to find Server Action", and a `<script>` or stylesheet under
  `/_next/static/` that fails to load (while the browser is online). A plain network failure
  ("Failed to fetch") or an API error never counts.
- Reacts with **one** `location.reload()` of the current URL per build: the reload is recorded in
  `sessionStorage` (`basefyio:skew-reload`), and a second failure on the same build within
  10 minutes shows the banner instead, so it can never loop.
- With unsaved input (the user typed into a form field of this page and has not submitted it,
  or the page marks `[data-unsaved="true"]`), it does not reload; it shows a small
  non-blocking banner, "A new version is available. Reload", at the bottom left.
- While the tab is visible it fetches `/api/version` every 5 minutes (and when the tab becomes
  visible again, at most once a minute) and shows the banner when the server runs another build.
- It never touches tokens or the session; a reload keeps the user signed in (the session lives
  in localStorage), and there is no session-expired wall anywhere in this path.

The error boundaries (`app/error.tsx`, `app/global-error.tsx`, and in the dashboard
`app/dashboard/error.tsx` and `app/dashboard/projects/[id]/error.tsx`) call the same recovery
first: for a skew error they show "Updating to the latest version…" and reload; only when the
one reload was already spent do they show "Something went wrong", and then their Retry button
reloads the page instead of re-rendering the same failing chunk.

Navigations Next.js handles itself: when an RSC response comes from another build (the build id
is now the commit sha), the App Router falls back to a full page load.

## `/api/version`

Both Next apps (admin-ui and website, not platform-api) answer `/api/version`:

```json
{ "app": "admin-ui", "buildId": "<commit sha>", "version": "5.1.5" }
```

Prerendered at build time, cacheable for 30 s. The blue/green smoke test should compare
`buildId` with the commit it deployed, through the green preview address, before the switch.

## Server actions and other build-dependent state

Neither app uses server actions (no `"use server"` anywhere), so a mixed pair of builds cannot
hit an action-id mismatch, and `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is not needed. If an action
is added, set that key from a Kubernetes Secret, identical for every release; a per-build key
makes every action posted from an old tab fail. Route handlers (`/api/proxy/*`, `/api/version`,
`/api/docs-nav`, …) are plain HTTP and hold no per-build state.

## Verify on a staging build

1. Build image A from one commit and image B from the next one with
   `PREVIOUS_IMAGE=<image A digest>` (the workflow does this when A is `:latest`).
2. `docker run --rm <B> sh -c 'cat .next/static/skew-history.json | head -c 400; ls .next/static/chunks | wc -l'`:
   the history lists B then A, and B holds more chunks than its own build produced.
3. Pick a chunk URL from a page served by A (`curl -s <A>/login | grep -o '/_next/static/chunks/[^"]*' | head -1`)
   and request it from B: `curl -sI <B><chunk>` must answer 200 with
   `cache-control: public, max-age=31536000, immutable`.
4. `curl -s <B>/api/version` returns B's sha; `curl -sI <B>/login` shows
   `cache-control: private, no-cache, must-revalidate`.
5. Run the skew spec against B: `cd e2e && E2E_BASE_URL=<B> npx playwright test --project skew`.

## Residual risks

- A tab older than the retention (more than 7 days and more than 5 builds) still misses chunks;
  the client reload covers it.
- During a rolling update (not blue/green), new HTML may ask an old pod for a new chunk; the
  client reload covers it, and blue/green removes the case.
- After a rollback from green to blue, tabs that loaded green miss green's own chunks; the
  client reload covers it.
- Image size grows by the static files of the retained builds (typically a few MB per build,
  most chunks are shared between builds).
