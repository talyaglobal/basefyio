# Home page cache (website)

One render of the home page costs tens of milliseconds of CPU on a fast machine and several times that on a small
server, and the result is the same for everybody who shares a language. The website keeps finished home pages in the
memory of the server process, so most visits do not render. Only `/` of the main site is kept, nothing else.

## How it works

1. `src/middleware.ts` (Node.js runtime) decides host and language as before. For a page load of `/` on the
   main site, `homeVariant()` in `src/lib/home-cache.ts` names the variant.
2. `src/lib/page-cache.ts` holds the finished pages, already gzipped (70 to 80 kB each, at most 24: about 2 MB; pages just
   replaced stay a little longer, at most 64 in all).
   - up to 30 s old: served as it is;
   - 30 to 60 s: served, and one render starts in the background;
   - older: never served, the visitor waits for the new render. Concurrent visitors share one render.
3. The page is rendered by a request of the server to itself (`127.0.0.1:$PORT`). **It carries nothing of the
   visitor's request but the variant**, so one visitor's data cannot reach another. A result is kept only if it is
   a complete 200 page whose `<html lang>` and `data-locale-source` are the variant's.
4. The middleware rewrites the visit to `src/pages/api/home-page.ts`, which sends the bytes. (Next.js removes
   `Content-Encoding` from middleware and App Router answers; a Pages Router API route may set it.) Asked directly, that
   address answers 404: a page is named by a random id that never leaves the server.

## The key

| Part | Why |
|---|---|
| Protocol and host | The canonical address and the social tags. Only the host of `NEXT_PUBLIC_SITE_URL` (set at build time) is kept; any other name, local names and IP addresses included, is rendered per request, so a caller cannot fill the cache with names of its own |
| Language | The text, `<html lang>`, the current item of the language menu |
| Where the language came from | `data-locale-source` |
| Signed-in marker, yes or no | "Dashboard" or "Sign in" in the header. The page holds no account data |

The list of languages switched on is read from the environment, so it is the same for the life of the process. The privacy
region and the consent banner are worked out in the browser. There is no nonce.

The home page may depend on nothing else of a request. For a new dependency (another cookie, a header) add it to
`HomeVariant`, to the key in `cachedHome()` and to `fillHeaders()`.

## What is still rendered per request

Other pages, the docs and status hosts, `HEAD` and `POST`, an address with a query (`/?utm_source=x`), client-side
navigation and prefetch (RSC requests do not accept `text/html`), clients that do not name `text/html` (health checks,
`curl`), and any other host name.

## Freshness and failures

- The page reads plans, changelog, status, npm versions and launch prices from `src/lib/upstream-json.ts`, which keeps
  them warm in the background and reads them once when the server starts. The first render of a new process
  therefore finds the data, or joins the read that is under way.
- The page adds up to 60 s to the age of that data. The status line is at most about 2 minutes old (60 s before the
  cache), a changed price normally too, and 3 minutes when the API is slow. The launch label can stay for 60 s after its end date.
- If one of them did not answer, `app/page.tsx` marks the page (`data-home-data="partial"`) and it is kept for 5 s, never
  longer: the next visitor after that waits for a new render.
- If the internal render fails or takes over 8 s, the visitors who waited get the page rendered the usual way, and the cache
  tries again after 10 s. The log line starts with `[page-cache]`. This happens on a server that is overloaded (the render
  waits behind the others) and on one that is shutting down (it no longer accepts connections); no visitor sees an error.
- Browsers still get `cache-control: private, no-cache, must-revalidate`; no shared cache may keep the page. The
  cache dies with the process, so a release never serves the page of another build.

## Known limits

- **It helps under load, not after silence.** Each process has its own cache and an entry lives for 60 s. A visitor who comes
  after a quiet minute, or to a pod that has not rendered that variant yet, waits for a render.
- With many languages on, there are more variants than 24 places (languages x sources x signed-in). The least used go first; the answer
  stays right, the hit rate falls. Raise `max` in `home-cache.ts` then.
- A request made by hand that says both `RSC: 1` and `Accept: text/html` gets HTML. Next.js hides `RSC` from the middleware; browsers never send this pair.

## Check

- `x-home-cache: hit | stale | miss` on the response; no header means the page was rendered per request.
- `npm run home:check -- http://127.0.0.1:<port>` against a production build with `I18N_SITE_LOCALES=en,tr`: visitors
  of each language, cookie and country, one by one and all at once.
- After a release: `/` with `Accept: text/html` and `bf_locale=tr`, then `en`, several times each: the language is right every
  time and `x-home-cache` turns to `hit`. Watch the website logs for `[page-cache]` (now and then under load is normal, a steady
  stream means that no page is ever kept) and the memory of the pods.

## Switch off

`HOME_PAGE_CACHE=off` in the environment of the website server switches the cache off; every visit is rendered as before. The
server reads it on each request, but a pod gets a changed environment only when it starts.

- **Compose:** add `HOME_PAGE_CACHE: "off"` to the `website` service and run `docker compose up -d website`.
- **Kubernetes with blue/green:** set the variable on the website Deployment of the idle color, then release the commit that is
  already live again with `--force` for the website alone ([blue/green releases](blue-green-deploys.md), "Configuration
  changes"). Record it in the manifests too. Never change the live color in place.
- **A wrong page in production right now:** switch the website back to the previous color first, which takes seconds. Then
  switch the cache off.
