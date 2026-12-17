# Functions acceptance results

Target https://api.basefyio.com/api, project a09b4515-d035-4888-9074-90746a70f2aa, 2026-12-17T13:56:46.099Z, mode safe.

**76 green, 64 red, 26 skipped of 166**

| Suite | Green | Red | Skipped |
|---|---|---|---|
| auth | 27 | 0 | 6 |
| conformance | 25 | 0 | 0 |
| deploy | 11 | 10 | 1 |
| egress-ports | 0 | 1 | 12 |
| egress | 0 | 18 | 0 |
| events | 1 | 3 | 5 |
| scenarios | 1 | 12 | 1 |
| schedules | 0 | 2 | 1 |
| secrets | 9 | 0 | 0 |
| stage15 | 0 | 5 | 0 |
| streaming | 0 | 2 | 0 |
| templates | 2 | 11 | 0 |

| Id | Area | Test | Result | Note |
|---|---|---|---|---|
| A-key-none | auth | key mode, none credential -> 401 unauthorized | green |  |
| A-key-anon | auth | key mode, anon credential -> 200 | green |  |
| A-key-service | auth | key mode, service credential -> 200 | skipped | ACC_SERVICE_KEY not set |
| A-key-user | auth | key mode, user credential -> 200 | skipped | anonymous sign-in unavailable |
| A-key-expired | auth | key mode, expired credential -> 401 unauthorized | green |  |
| A-key-other | auth | key mode, other credential -> 403 forbidden | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| A-key-platform | auth | key mode, platform credential -> 401 unauthorized | green |  |
| A-key-dashboard | auth | key mode, dashboard credential -> 401 unauthorized | green |  |
| A-key-none-bare | auth | key mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none-bare | auth | user mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none-bare | auth | public mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none | auth | user mode, none credential -> 401 unauthorized | green |  |
| A-user-anon | auth | user mode, anon credential -> 401 unauthorized | green |  |
| A-user-service | auth | user mode, service credential -> 200 | skipped | ACC_SERVICE_KEY not set |
| A-user-user | auth | user mode, user credential -> 200 | skipped | anonymous sign-in unavailable |
| A-user-expired | auth | user mode, expired credential -> 401 unauthorized | green |  |
| A-user-other | auth | user mode, other credential -> 403 forbidden | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| A-user-platform | auth | user mode, platform credential -> 401 unauthorized | green |  |
| A-user-dashboard | auth | user mode, dashboard credential -> 401 unauthorized | green |  |
| A-key-none-bare | auth | key mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-user-none-bare | auth | user mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none-bare | auth | public mode, no credential, bare path without a project -> 401 unauthorized | green |  |
| A-public-none | auth | public mode, none credential -> 200 | green |  |
| A-public-anon | auth | public mode, anon credential -> 200 | green |  |
| A-public-service | auth | public mode, service credential -> 200 | skipped | ACC_SERVICE_KEY not set |
| A-public-user | auth | public mode, user credential -> 200 | skipped | anonymous sign-in unavailable |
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
| D9-2 | archive | refused: absolute path | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:50.672Z: expected 400, got 429 |
| D9-3 | archive | refused: symlink entry | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:50.790Z: expected 400, got 429 |
| D9-4 | archive | refused: hardlink entry | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:50.906Z: expected 400, got 429 |
| D9-5 | archive | refused: duplicate path | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.023Z: expected 400, got 429 |
| D9-6 | archive | refused: no entrypoint | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.143Z: expected 400, got 429 |
| D9-7 | archive | refused: not gzip | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.271Z: expected 400, got 429 |
| D9-8 | archive | refused: corrupt gzip | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.399Z: expected 400, got 429 |
| D9-9 | archive | refused: empty archive | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.559Z: expected 400, got 429 |
| D9-10 | archive | refused: decompression bomb (ratio) | **RED** | status {"statusCode":429,"message":"A project can deploy at most 60 times an hour. Try again later.","code":"DEPLOY_RATE_LIMITED","timestamp":"2026-12-17T13:37:51.713Z: expected 400, got 429 |
| D10 | archive | wrong media type refused 415 | **RED** | value: expected 415, got 429 |
| D11 | archive | no version or function was created by any refused upload | green |  |
| D12 | deploy | delete removes the function; calls answer function_not_found | green |  |
| D14 | deploy | lockfile honoured (Stage 14) | skipped | Stage 14 not built |
| P1 | egress ports | GET egress lists the safe TCP ports, never a mail port | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P2 | egress ports | a granted host:port opens through the proxy | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P3 | egress ports | the same host on a port that is not granted is refused | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P4 | egress ports | a host:port grant does not open other hosts on that port | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P5 | egress ports | mail ports are refused at run time with no grant possible | **RED** | deploy of acc-net-tcp kept answering 409/429 |
| P6-1 | egress ports | grant refused: a mail port | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-2 | egress ports | grant refused: port 25 | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-3 | egress ports | grant refused: a port outside the safe set | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-4 | egress ports | grant refused: a private address | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-5 | egress ports | grant refused: the metadata address | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-6 | egress ports | grant refused: IPv4-mapped IPv6 loopback | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-7 | egress ports | grant refused: a wildcard | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| P6-8 | egress ports | grant refused: port 443 (needs no port) | skipped | host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS) |
| X1 | egress | allowed public host answers | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-1 | egress | refused: cloud metadata address | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-2 | egress | refused: 10.0.0.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-3 | egress | refused: 192.168.1.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-4 | egress | refused: 172.16.0.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-5 | egress | refused: loopback | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-6 | egress | refused: localhost | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-7 | egress | refused: decimal loopback 2130706433 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-8 | egress | refused: hex loopback 0x7f.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-9 | egress | refused: octal 0177.0.0.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-10 | egress | refused: short form 127.1 | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-11 | egress | refused: IPv6 loopback | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-12 | egress | refused: IPv4-mapped IPv6 metadata | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-13 | egress | refused: non-standard port 22 on a public host | **RED** | deploy of acc-egress kept answering 409/429 |
| X2-14 | egress | refused: non-standard port 6379 | **RED** | deploy of acc-egress kept answering 409/429 |
| X3 | egress | redirect from a public host to a private address is not followed into the private range | **RED** | deploy of acc-egress kept answering 409/429 |
| X4 | egress | WebSocket out to a public host | **RED** | deploy of acc-egress kept answering 409/429 |
| X5 | egress | HTTP/2 out: fetch to an h2-only host answers | **RED** | deploy of acc-egress kept answering 409/429 |
| E1 | events | database trigger on a table: created, installed (state active), listed | **RED** | deploy of acc-events kept answering 409/429 |
| M12 | M12 row event | a row insert runs the function once, under 5 s p95 (10 rows, signature checked by the function) | skipped | no trigger (E1 failed) |
| E2 | events | a 5xx is retried with backoff and then delivered (attempt 2); a function that keeps failing ends dead | skipped | no trigger (E1 failed) |
| E3 | events | "run again" queues a dead event once more; a delivered event cannot be queued while running | skipped | no trigger (E1 failed) |
| E4 | events | a caller cannot pose as an event: x-bf-trigger and x-bf-event-* sent by a caller never reach the function | **RED** | deploy of acc-events kept answering 409/429 |
| E5 | events | Prefer: respond-async answers 202 with an id; the status route reports succeeded | **RED** | deploy of acc-events kept answering 409/429 |
| E6 | events | removing the trigger removes the hook: a later insert makes no event | skipped | no trigger (E1 failed) |
| E7 | events | storage and auth triggers: object created and user signed in run the function | skipped | covered by platform-api jest (function-triggers.spec.ts); needs a bucket and an end-user login in the fixture project |
| E8 | events | clean-up: drop the test table | green |  |
| M1a | M1 webhook | signed event accepted on the raw body | **RED** | deploy of acc-webhook-signature kept answering 409/429 |
| M1b | M1 webhook | a body altered by one byte is refused | **RED** | deploy of acc-webhook-signature kept answering 409/429 |
| M1c | M1 webhook | stale timestamp and missing header refused | **RED** | deploy of acc-webhook-signature kept answering 409/429 |
| M2 | M2 db write | service-role call to the project REST root from inside a function | **RED** | deploy of acc-account-svc kept answering 409/429 |
| M3 | M3 FCM | RS256 JWT via Web Crypto verified; FCM v1 endpoint reached over fetch (no node:http2) | **RED** | deploy of acc-push-fcm kept answering 409/429 |
| M4 | M4 APNs | ES256 provider token signed; APNs sandbox host reached over fetch on 443 | **RED** | deploy of acc-push-apns kept answering 409/429 |
| M5 | M5 AI stream | token stream: first chunk early, no layer buffers (stand-in for a model; no key) | **RED** | deploy of acc-stream kept answering 409/429 |
| M6a | M6 OAuth | state issued and checked statelessly, bad state refused (public mode, no cookies) | **RED** | deploy of acc-oauth-callback kept answering 409/429 |
| M6b | M6 OAuth | redirect to the app link (custom scheme listed in redirectSchemes) survives the gateway | **RED** | deploy of acc-oauth-callback kept answering 409/429 |
| M7 | M7 image | 4 MP JPEG to a 512 px thumbnail with npm:jpeg-js, within limits | **RED** | deploy of acc-image-thumbnail kept answering 409/429 |
| M8 | M8 cron | scheduled clean-up template answers and tags the trigger (24 h run: staging) | green |  |
| M9 | M9 account | user-mode function sees the caller (token forwarded to the project auth); anon key alone refused | skipped | no end-user token: anonymous sign-in is off in the fixture project; set ACC_USER_TOKEN |
| M10 | M10 receipt | valid and invalid receipts told apart; store API reached | **RED** | deploy of acc-receipt kept answering 409/429 |
| M11 | M11 mail | HTTPS mail API reached and its error mapped (no provider key) | **RED** | deploy of acc-mail-api kept answering 409/429 |
| C1 | schedules | */5 schedule: create, list, change payload | **RED** | deploy of acc-cron-cleanup kept answering 409/429 |
| C2 | schedules | invalid cron and a 1-minute cron on a free-like plan are refused with the documented code | **RED** | deploy of acc-cron-cleanup kept answering 409/429 |
| C4 | schedules | delete the schedule | skipped | no schedule |
| E1 | secrets | set a secret; list shows name + digest, never the value | green |  |
| E2 | secrets | secret visible in env on the next call | green |  |
| E3 | secrets | replace is visible on the next call | green |  |
| E4 | secrets | reserved names refused (BASEFYIO_*, SUPABASE_*) | green |  |
| E5 | secrets | bad names and oversize values refused | green |  |
| E6 | secrets | injected env: the documented names are present, service key present | green |  |
| E7 | secrets | secret value never appears in logs | green |  |
| E8 | logs | console.log and console.error lines are collected | green |  |
| E9 | secrets | unset removes it; next call no longer sees it; unknown name 404 | green |  |
| X1 | stage15 | custom CORS: the preflight answers from the function's list; other origins get no allow headers | **RED** | deploy of acc-opts kept answering 409/429 |
| X2 | stage15 | CORS mode "function": the function answers its own preflight | **RED** | deploy of acc-opts kept answering 409/429 |
| X3 | stage15 | per-address limit of a public function: 429 rate_limited with Retry-After | **RED** | deploy of acc-opts kept answering 409/429 |
| X4 | stage15 | rateLimit is refused on a function that needs a key | **RED** | deploy of acc-opts kept answering 409/429 |
| X5 | stage15 | EdgeRuntime.waitUntil work finishes after the response | **RED** | deploy of acc-opts kept answering 409/429 |
| ST1 | streaming | SSE: 8 events at 1 s, all arrive, largest gap under 1.5 s | **RED** | deploy of acc-stream kept answering 409/429 |
| ST2 | streaming | first 5-byte chunk reaches the client before the second is sent (no layer buffers) | **RED** | deploy of acc-stream kept answering 409/429 |
| T0 | templates | template secrets set before the first deploy (only names the project does not hold) | green |  |
| T1 | templates | hello: greets with the name from the body and its own function name | **RED** | deploy of acc-tpl-hello kept answering 409/429 |
| T2 | templates | payment-webhook (public): signed event accepted with no key; altered, stale, unsigned and GET refused | **RED** | deploy of acc-tpl-payment-webhook kept answering 409/429 |
| T3 | templates | push-fcm: RS256 assertion signed in the function and sent to the token endpoint; bad input refused | **RED** | deploy of acc-tpl-push-fcm kept answering 409/429 |
| T4 | templates | push-apns: ES256 provider token signed and APNs reached over fetch on 443 | **RED** | deploy of acc-tpl-push-apns kept answering 409/429 |
| T5 | templates | ai-stream: prompt forwarded with the secret key, upstream body piped back; empty prompt refused | **RED** | deploy of acc-tpl-ai-stream kept answering 409/429 |
| T6 | templates | oauth-exchange: code exchanged at the token endpoint, access token returned; missing redirect refused | **RED** | deploy of acc-tpl-oauth-exchange kept answering 409/429 |
| T7 | templates | image-thumbnail: JPEG resized with npm:jpeg-js; width and type checked | **RED** | deploy of acc-tpl-image-thumbnail kept answering 409/429 |
| T8 | templates | scheduled-cleanup: refused for a project key; run now from a schedule reaches it tagged cron | **RED** | deploy of acc-tpl-scheduled-cleanup kept answering 409/429 |
| T9 | templates | account-deletion: a caller without a user token is refused before anything is deleted | **RED** | deploy of acc-tpl-account-deletion kept answering 409/429 |
| T10 | templates | receipt-validation: App Store and Play requests signed (ES256, RS256) and sent; bad body refused | **RED** | deploy of acc-tpl-receipt-validation kept answering 409/429 |
| T11 | templates | send-mail: message posted to the mail API with the key; bad recipient refused | **RED** | deploy of acc-tpl-send-mail kept answering 409/429 |
| T99 | templates | template secrets removed | green |  |
