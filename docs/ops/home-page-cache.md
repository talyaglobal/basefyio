# Home page cache (website)

One render of the home page costs hundreds of milliseconds of CPU on the server, and the result is the
same for everybody who shares a language. The website keeps finished home pages in the memory of the server
process, so most visits do not render.

## How it works

1. `src/middleware.ts` (Node.js runtime) decides host and language as before. For a page load of `/` on the
   main site, `homeVariant()` in `src/lib/home-cache.ts` names the variant: host, protocol, language, where the
   language came from (`data-locale-source`), and whether the visitor has the signed-in marker.
2. `src/lib/page-cache.ts` holds the finished pages, already gzipped (about 90 kB each, at most 24).
   - up to 30 s old: served as it is;
   - 30 to 60 s: served, and one render starts in the background;
   - older: never served, the visitor waits for the new render. Concurrent visitors share one render.
3. The page is rendered by a request of the server to itself (`127.0.0.1:$PORT`). **It carries nothing of the
   visitor's request but the variant**, so one visitor's data cannot reach another. A result is kept only if it is
   a complete 200 page whose `<html lang>` and `data-locale-source` are the variant's.
4. The middleware rewrites the visit to `src/pages/api/home-page.ts`, which sends the bytes. (Next.js removes
   `Content-Encoding` from middleware and App Router answers; a Pages Router API route may set it.)

Everything else is rendered per request as before: other pages, the docs and status hosts, `HEAD`, an address
with a query, RSC requests (they do not accept `text/html`), any other host name.

## Freshness and failures

- Plans, changelog, status, npm versions and launch prices are cached for a minute of their own
  (`src/lib/upstream-json.ts`), so the page can show data up to a minute older than before.
- If one of them did not answer, `app/page.tsx` marks the page (`data-home-data="partial"`) and it is kept for 5 s.
- If the internal render fails or takes over 8 s, visitors get the page rendered the usual way, and the cache
  tries again after 10 s. The log line starts with `[page-cache]`.
- Browsers still get `cache-control: private, no-cache, must-revalidate`; no shared cache may keep the page. The
  cache dies with the process, so a release never serves the page of another build.

## When the home page changes

It may depend on nothing of the request but what `HomeVariant` names. New dependency (another cookie, a header):
add it to `HomeVariant`, to the key in `cachedHome()` and to `fillHeaders()`.

## Check and switch off

- `x-home-cache: hit | stale | miss` on the response; no header means the page was rendered per request.
- `npm run home:check -- http://127.0.0.1:<port>` against a production build with `I18N_SITE_LOCALES=en,tr`: visitors
  of each language, cookie and country, one by one and all at once.
- `HOME_PAGE_CACHE=off` in the environment switches the cache off.
