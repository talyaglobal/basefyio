# Home page cache (website)

One render of the home page costs tens of milliseconds of CPU on a fast machine and several times that on a small
server, and the result is the same for everybody who shares a language. The website keeps finished home pages in the
memory of the server process, so most visits do not render. Only `/` of the main site is kept, nothing else.

## How it works

1. `src/middleware.ts` (Node.js runtime) decides host and language as before. For a page load of `/` on the
   main site, `homeVariant()` in `src/lib/home-cache.ts` names the variant.
2. `src/lib/page-cache.ts` holds the finished pages, already gzipped (74 to 84 kB each), with a place for every variant
   there can be ("Sizes" below).
   - up to 30 s old: served as it is;
   - 30 to 60 s: served, and one render starts in the background;
   - older: never served, the visitor waits for the new render. Concurrent visitors share one render.
3. The page is rendered by a request of the server to itself (`127.0.0.1:$PORT`). **It carries nothing of the
   visitor's request but the variant**, so one visitor's data cannot reach another. A result is kept only if it is
   a complete 200 page whose `<html lang>` and `data-locale-source` are the variant's.
4. The middleware rewrites the visit to `src/pages/api/home-page.ts`, which sends the bytes. (Next.js removes
   `Content-Encoding` from middleware and App Router answers; a Pages Router API route may set it.) Asked directly, that
   address answers 404: the request must carry a secret of the process that never leaves the server.
5. Between the two, `handOver()` in `src/lib/home-pages.ts` keeps the page **for each answer that waits for it**, until the route
   has taken it. It does not matter what the cache has dropped or replaced since. If there is no room for another page, the visit is
   rendered the usual way; a page that was promised is never dropped to make room. Should a page be missing all the same,
   the route renders it for that visitor (`x-home-cache: lost`, and a line in the log); `/` never answers 404.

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

## Sizes

One number, `MAX_PAGES` in `src/lib/home-pages.ts`, limits both the pages in the cache and the different pages waiting to be
sent, so the two cannot drift apart. It is worked out from the language registry: each language can come from the cookie, the country or
`Accept-Language`, English also by default; signed in or not; https or http.

| | Variants | Memory at about 78 kB |
|---|---|---|
| Twelve languages on, https (Hindi has no country) | 72 | 5.6 MB |
| The same, http too | 144 | 11 MB |
| `MAX_PAGES` (the 13 languages of the registry) | 160 | 12.5 MB |
| The most there can be: a full cache, and as many replaced pages waiting to be sent | 320 | 25 MB |

Because every variant has a place, neither traffic nor a caller who changes cookies and headers can push a page out, and
one variant is rendered at most about twice a minute. A page whose visitor left before the route ran makes room after 60 s, when the
room is needed. A new part of the key or a new source of the language must go into `MAX_PAGES`; `home-pages.test.ts` counts the languages and sources
that the routing rules give and fails when they no longer fit.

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
- Each variant is rendered for its own first visitor. With twelve languages that is up to 72 first renders per process, and a
  language with few visitors is mostly rendered.
- A request made by hand that says both `RSC: 1` and `Accept: text/html` gets HTML. Next.js hides `RSC` from the middleware; browsers never send this pair.

## Check

- `x-home-cache: hit | stale | miss | lost` on the response (`lost` should never be seen); no header means the page was rendered per request.
- `I18N_SITE_LOCALES=<list> npm run home:check -- http://127.0.0.1:<port> [host] [list]` against a production build started with the same
  list (from the variable or the last argument). A visitor for every variant, one by one, all at once, and for 40 s while every variant
  is asked for as fast as the server answers and one visitor keeps asking for the same page. What each must get comes from
  the routing rules. It counts the answers on `/` that were not a 200 with the visitor's own page. With `HOME_PAGE_CACHE=off`
  for both the server and the check, it checks that nothing comes from memory. Run it with `en,tr` and with every language that is on.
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
