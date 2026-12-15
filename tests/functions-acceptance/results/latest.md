# Functions acceptance results

Target https://api.basefyio.com/api, project a09b4515-d035-4888-9074-90746a70f2aa, 2026-12-15T18:47:56.701Z, mode safe.

**18 green, 4 red, 0 skipped of 22**

| Suite | Green | Red | Skipped |
|---|---|---|---|
| auth | 1 | 0 | 0 |
| conformance | 4 | 0 | 0 |
| scenarios | 8 | 2 | 0 |
| schedules | 3 | 0 | 0 |
| secrets | 2 | 2 | 0 |

| Id | Area | Test | Result | Note |
|---|---|---|---|---|
| A-key-other | auth | key mode, other credential -> 403 forbidden | green | tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403 |
| H6 | handler | sub-path and query arrive intact | green |  |
| R6 | relay | function_error / no_handler: a throw answers 500 and is logged | green |  |
| S3 | response | Location to another site is dropped | green |  |
| S4 | response | same-origin Location path is kept | green |  |
| M1a | M1 webhook | signed event accepted on the raw body | green |  |
| M1b | M1 webhook | a body altered by one byte is refused | green |  |
| M1c | M1 webhook | stale timestamp and missing header refused | green |  |
| M2 | M2 db write | service-role call to the project REST root from inside a function | **RED** | {"code":"function_error","message":"The function threw an error; see its logs."}: expected 200, got 500 |
| M6a | M6 OAuth | state issued and checked statelessly, bad state refused (public mode, no cookies) | green |  |
| M6b | M6 OAuth | redirect to the app link (custom scheme) survives the gateway | **RED** | Location rewritten/dropped by the gateway: expected "myapp://auth/callback?ok=1", got null |
| M7 | M7 image | 4 MP JPEG to a 512 px thumbnail with npm:jpeg-js, within limits | green | fails clearly on the free-like pilot plan (CPU limit 1000 ms, relay 502 function_crashed with a CPU message); a Pro run is needed to measure the fit |
| M8 | M8 cron | scheduled clean-up template answers and tags the trigger (24 h run: staging) | green |  |
| M10 | M10 receipt | valid and invalid receipts told apart; store API reached | green | store verifyReceipt status 21002; real store receipts need a sandbox purchase (unproven) |
| M11 | M11 mail | HTTPS mail API reached and its error mapped (no provider key) | green | provider answered 401 validation_error; test-mode acceptance needs a key (unproven) |
| C1 | schedules | */5 schedule: create, list, change payload | green |  |
| C2 | schedules | invalid cron and a 1-minute cron on a free-like plan are refused with the documented code | green | every-minute on this plan: 400 |
| C4 | schedules | delete the schedule | green |  |
| E1 | secrets | set a secret; list shows name + digest, never the value | green |  |
| E2 | secrets | secret visible in env on the next call | green |  |
| E3 | secrets | replace is visible on the next call | **RED** | stale on the next call; visible after about 5 s |
| E9 | secrets | unset removes it; next call no longer sees it; unknown name 404 | **RED** | stale on the next call; visible after about 5 s |
