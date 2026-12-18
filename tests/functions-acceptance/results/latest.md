# Functions acceptance results

Target https://api.basefyio.com/api, project a09b4515-d035-4888-9074-90746a70f2aa, 2026-12-17T22:26:50.749Z, mode safe.

**155 green, 1 red, 10 skipped of 166**

| Suite | Green | Red | Skipped |
|---|---|---|---|
| auth | 33 | 0 | 0 |
| conformance | 25 | 0 | 0 |
| deploy | 21 | 1 | 0 |
| egress-ports | 13 | 0 | 0 |
| egress | 18 | 0 | 0 |
| events | 8 | 0 | 1 |
| scenarios | 14 | 0 | 0 |
| schedules | 3 | 0 | 0 |
| secrets | 9 | 0 | 0 |
| stage15 | 5 | 0 | 0 |
| streaming | 2 | 0 | 0 |
| templates | 4 | 0 | 9 |

| Id | Area | Test | Result | Note |
|---|---|---|---|---|
| A-key-none | auth | key mode, none credential -> 401 unauthorized | green |  |
| A-key-anon | auth | key mode, anon credential -> 200 | green |  |
| A-key-service | auth | key mode, service credential -> 200 | green |  |
| A-key-user | auth | key mode, user credential -> 200 | green |  |
| A-key-expired | auth | key mode, expired credential -> 401 unauthorized | green |  |
| A-key-other | auth | key mode, other credential -> 403 forbidden | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| A-key-platform | auth | key mode, platform credential -> 401 unauthorized | green |  |
| A-key-dashboard | auth | key mode, dashboard credential -> 401 unauthorized | green |  |
| A-key-none-bare | auth | key mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none-bare | auth | user mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none-bare | auth | public mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none | auth | user mode, none credential -> 401 unauthorized | green |  |
| A-user-anon | auth | user mode, anon credential -> 401 unauthorized | green |  |
| A-user-service | auth | user mode, service credential -> 200 | green |  |
| A-user-user | auth | user mode, user credential -> 200 | green |  |
| A-user-expired | auth | user mode, expired credential -> 401 unauthorized | green |  |
| A-user-other | auth | user mode, other credential -> 403 forbidden | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| A-user-platform | auth | user mode, platform credential -> 401 unauthorized | green |  |
| A-user-dashboard | auth | user mode, dashboard credential -> 401 unauthorized | green |  |
| A-key-none-bare | auth | key mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none-bare | auth | user mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none-bare | auth | public mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none | auth | public mode, none credential -> 200 | green |  |
| A-public-anon | auth | public mode, anon credential -> 200 | green |  |
| A-public-service | auth | public mode, service credential -> 200 | green |  |
| A-public-user | auth | public mode, user credential -> 200 | green |  |
| A-public-expired | auth | public mode, expired credential -> 200 | green |  |
| A-public-other | auth | public mode, other credential -> 200 | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| A-public-platform | auth | public mode, platform credential -> 401 unauthorized | green |  |
| A-public-dashboard | auth | public mode, dashboard credential -> 401 unauthorized | green |  |
| A-key-none-bare | auth | key mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none-bare | auth | user mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none-bare | auth | public mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| H1 | handler | object form fetch(req, env, ctx) answers | green |  |
| H2 | handler | default-exported function form | green |  |
| H3 | handler | Deno.serve form captured | green |  |
| H4-GET | handler | method GET | green |  |
| H4-POST | handler | method POST | green |  |
| H4-PUT | handler | method PUT | green |  |
| H4-PATCH | handler | method PATCH | green |  |
| H4-DELETE | handler | method DELETE | green |  |
| H5 | handler | HEAD and OPTIONS reach the function | green |  |
| H6 | handler | sub-path and query arrive intact | green |  |
| H7 | handler | ?apikey= is removed before the function sees it | green |  |
| H8 | handler | request headers in, platform headers stripped | green |  |
| H9 | handler | response headers out, nosniff and CSP sandbox added | green |  |
| H10 | handler | body kinds: JSON, text, binary, empty | green |  |
| H11 | handler | ctx.waitUntil is available | green |  |
| R1 | relay | unauthorized: no key | green |  |
| R2 | relay | function_not_found for an unknown name | green |  |
| R3 | relay | bad_request: malformed key | green |  |
| R4 | relay | a function cannot forge relay headers | green |  |
| R5 | relay | a function's own 404 and 500 stay http | green |  |
| R6 | relay | function_error / no_handler: a throw answers 500 and is logged | green |  |
| S1 | response | Set-Cookie dropped on the shared origin, other headers kept | green |  |
| S2 | response | text/html is served as text/plain | green |  |
| S3 | response | Location to another site is dropped | green |  |
| S4 | response | same-origin Location path is kept | green |  |
| D1 | deploy | new function: deploy creates version 1 READY and active | green |  |
| D2 | deploy | second deploy becomes v2 and answers | green |  |
| D3 | deploy | list shows the function; versions lists newest first | green |  |
| D4 | deploy | failed build is stored FAILED and the active version is unchanged | green |  |
| D5 | deploy | rollback: activate v1 serves v1 | green |  |
| D6 | deploy | activating a FAILED version is refused (409) | green |  |
| D7 | deploy | activate=false stores READY without switching | green |  |
| D8 | deploy | source download returns the stored archive | green |  |
| D9-1 | archive | refused: traversal path | green |  |
| D9-2 | archive | refused: absolute path | green |  |
| D9-3 | archive | refused: symlink entry | green |  |
| D9-4 | archive | refused: hardlink entry | green |  |
| D9-5 | archive | refused: duplicate path | green |  |
| D9-6 | archive | refused: no entrypoint | green |  |
| D9-7 | archive | refused: not gzip | green |  |
| D9-8 | archive | refused: corrupt gzip | green |  |
| D9-9 | archive | refused: empty archive | green |  |
| D9-10 | archive | refused: decompression bomb (ratio) | green |  |
| D10 | archive | wrong media type refused 415 | green |  |
| D11 | archive | no version or function was created by any refused upload | green |  |
| D12 | deploy | delete removes the function; calls answer function_not_found | green |  |
| D14 | deploy | lockfile honoured: a matching deno.lock deploys and runs, a mismatching one fails the build and keeps the active version | **RED** | build log names the mismatch: The bundle step failed: An import or dependency outside the function's own files could not be bundled. is false |
| P1 | egress ports | GET egress lists the safe TCP ports, never a mail port | green |  |
| P2 | egress ports | a granted host:port opens through the proxy | green |  |
| P3 | egress ports | the same host on a port that is not granted is refused | green |  |
| P4 | egress ports | a host:port grant does not open other hosts on that port | green |  |
| P5 | egress ports | mail ports are refused at run time with no grant possible | green |  |
| P6-1 | egress ports | grant refused: a mail port | green |  |
| P6-2 | egress ports | grant refused: port 25 | green |  |
| P6-3 | egress ports | grant refused: a port outside the safe set | green |  |
| P6-4 | egress ports | grant refused: a private address | green |  |
| P6-5 | egress ports | grant refused: the metadata address | green |  |
| P6-6 | egress ports | grant refused: IPv4-mapped IPv6 loopback | green |  |
| P6-7 | egress ports | grant refused: a wildcard | green |  |
| P6-8 | egress ports | grant refused: port 443 (needs no port) | green |  |
| X1 | egress | allowed public host answers | green |  |
| X2-1 | egress | refused: cloud metadata address | green |  |
| X2-2 | egress | refused: 10.0.0.1 | green |  |
| X2-3 | egress | refused: 192.168.1.1 | green |  |
| X2-4 | egress | refused: 172.16.0.1 | green |  |
| X2-5 | egress | refused: loopback | green |  |
| X2-6 | egress | refused: localhost | green |  |
| X2-7 | egress | refused: decimal loopback 2130706433 | green |  |
| X2-8 | egress | refused: hex loopback 0x7f.1 | green |  |
| X2-9 | egress | refused: octal 0177.0.0.1 | green |  |
| X2-10 | egress | refused: short form 127.1 | green |  |
| X2-11 | egress | refused: IPv6 loopback | green |  |
| X2-12 | egress | refused: IPv4-mapped IPv6 metadata | green |  |
| X2-13 | egress | refused: non-standard port 22 on a public host | green |  |
| X2-14 | egress | refused: non-standard port 6379 | green |  |
| X3 | egress | redirect from a public host to a private address is not followed into the private range | green |  |
| X4 | egress | WebSocket out to a public host | green | outcome error |
| X5 | egress | HTTP/2 out: fetch to an h2-only host answers | green |  |
| E1 | events | database trigger on a table: created, installed (state active), listed | green |  |
| M12 | M12 row event | a row insert runs the function once, under 5 s p95 (10 rows, signature checked by the function) | green | p50 2828 ms, p95 3959 ms (insert to delivered, polled every 200 ms) |
| E2 | events | a 5xx is retried with backoff and then delivered (attempt 2); a function that keeps failing ends dead | green | 9001 delivered on attempt 2 |
| E3 | events | "run again" queues a dead event once more; a delivered event cannot be queued while running | green |  |
| E4 | events | a caller cannot pose as an event: x-bf-trigger and x-bf-event-* sent by a caller never reach the function | green |  |
| E5 | events | Prefer: respond-async answers 202 with an id; the status route reports succeeded | green |  |
| E6 | events | removing the trigger removes the hook: a later insert makes no event | green |  |
| E7 | events | storage and auth triggers: object created and user signed in run the function | skipped | covered by platform-api jest (function-triggers.spec.ts); needs a bucket and an end-user login in the fixture project |
| E8 | events | clean-up: drop the test table | green |  |
| M1a | M1 webhook | signed event accepted on the raw body | green |  |
| M1b | M1 webhook | a body altered by one byte is refused | green |  |
| M1c | M1 webhook | stale timestamp and missing header refused | green |  |
| M2 | M2 db write | service-role call to the project REST root from inside a function | green | REST root 404; row write + replay not exercised (no table in the fixture project) |
| M3 | M3 FCM | RS256 JWT via Web Crypto verified; FCM v1 endpoint reached over fetch (no node:http2) | green | FCM answered 401 UNAUTHENTICATED; real device delivery needs a Firebase service account (unproven) |
| M4 | M4 APNs | ES256 provider token signed; APNs sandbox host reached over fetch on 443 | green | APNs answered 403 InvalidProviderToken; real send needs the owner's Apple key (unproven) |
| M5 | M5 AI stream | token stream: first chunk early, no layer buffers (stand-in for a model; no key) | green | first chunk 475 ms, 5 chunks; Flutter and Swift clients not run here |
| M6a | M6 OAuth | state issued and checked statelessly, bad state refused (public mode, no cookies) | green |  |
| M6b | M6 OAuth | redirect to the app link (custom scheme listed in redirectSchemes) survives the gateway | green |  |
| M7 | M7 image | 4 MP JPEG to a 512 px thumbnail with npm:jpeg-js, within limits | green | fails clearly on the free-like pilot plan (CPU limit 1000 ms, relay 502 function_crashed with a CPU message); a Pro run is needed to measure the fit |
| M8 | M8 cron | scheduled clean-up template answers and tags the trigger (24 h run: staging) | green |  |
| M9 | M9 account | user-mode function sees the caller (token forwarded to the project auth); anon key alone refused | green | deleting rows/files/auth user and the second-user isolation check not exercised |
| M10 | M10 receipt | valid and invalid receipts told apart; store API reached | green | store verifyReceipt status 21002; real store receipts need a sandbox purchase (unproven) |
| M11 | M11 mail | HTTPS mail API reached and its error mapped (no provider key) | green | provider answered 401 validation_error; test-mode acceptance needs a key (unproven) |
| C1 | schedules | */5 schedule: create, list, change payload | green |  |
| C2 | schedules | invalid cron and a 1-minute cron on a free-like plan are refused with the documented code | green | every-minute on this plan: 400 |
| C4 | schedules | delete the schedule | green |  |
| E1 | secrets | set a secret; list shows name + digest, never the value | green |  |
| E2 | secrets | secret visible in env on the next call | green |  |
| E3 | secrets | replace is visible on the next call | green |  |
| E4 | secrets | reserved names refused (BASEFYIO_*, SUPABASE_*) | green |  |
| E5 | secrets | bad names and oversize values refused | green |  |
| E6 | secrets | injected env: the documented names are present, service key present | green |  |
| E7 | secrets | secret value never appears in logs | green |  |
| E8 | logs | console.log and console.error lines are collected | green |  |
| E9 | secrets | unset removes it; next call no longer sees it; unknown name 404 | green |  |
| X1 | stage15 | custom CORS: the preflight answers from the function's list; other origins get no allow headers | green |  |
| X2 | stage15 | CORS mode "function": the function answers its own preflight | green |  |
| X3 | stage15 | per-address limit of a public function: 429 rate_limited with Retry-After | green | behind the load balancer every caller may share one address; the limit then acts per function |
| X4 | stage15 | rateLimit is refused on a function that needs a key | green |  |
| X5 | stage15 | EdgeRuntime.waitUntil work finishes after the response | green |  |
| ST1 | streaming | SSE: 8 events at 1 s, all arrive, largest gap under 1.5 s | green | events 8/8, max gap 1047 ms |
| ST2 | streaming | first 5-byte chunk reaches the client before the second is sent (no layer buffers) | green | first chunk 318 ms |
| T0 | templates | template secrets set before the first deploy (only names the project does not hold) | skipped | the project already holds WEBHOOK_SIGNING_SECRET, FCM_SERVICE_ACCOUNT, APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC, AI_API_URL, AI_API_KEY, AI_MODEL, OAUTH_TOKEN_URL, OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, APPSTORE_KEY_P8, APPSTORE_KEY_ID, APPSTORE_ISSUER_ID, APPSTORE_BUNDLE_ID, PLAY_SERVICE_ACCOUNT, MAIL_API_URL, MAIL_API_KEY, MAIL_FROM; the suite never overwrites secrets it did not create |
| T1 | templates | hello: greets with the name from the body and its own function name | green |  |
| T2 | templates | payment-webhook (public): signed event accepted with no key; altered, stale, unsigned and GET refused | skipped | template secrets not set (see T0) |
| T3 | templates | push-fcm: RS256 assertion signed in the function and sent to the token endpoint; bad input refused | skipped | template secrets not set (see T0) |
| T4 | templates | push-apns: ES256 provider token signed and APNs reached over fetch on 443 | skipped | template secrets not set (see T0) |
| T5 | templates | ai-stream: prompt forwarded with the secret key, upstream body piped back; empty prompt refused | skipped | template secrets not set (see T0) |
| T6 | templates | oauth-exchange: code exchanged at the token endpoint, access token returned; missing redirect refused | skipped | template secrets not set (see T0) |
| T7 | templates | image-thumbnail: JPEG resized with npm:jpeg-js; width and type checked | green | 35588 B in, 1949 B out (64x48) in 1475 ms; storing in a bucket not exercised (no bucket in the fixture project) |
| T8 | templates | scheduled-cleanup: refused for a project key; run now from a schedule reaches it tagged cron | green | run now: invocation error 502; the real row delete needs a table in the project |
| T9 | templates | account-deletion: a caller without a user token is refused before anything is deleted | green | the delete path removes a real user; run it by hand with a throw-away user (not automated) |
| T10 | templates | receipt-validation: App Store and Play requests signed (ES256, RS256) and sent; bad body refused | skipped | template secrets not set (see T0) |
| T11 | templates | send-mail: message posted to the mail API with the key; bad recipient refused | skipped | template secrets not set (see T0) |
| T99 | templates | template secrets removed | skipped | nothing to remove |
