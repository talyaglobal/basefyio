# Functions acceptance results

Target https://api.basefyio.com/api, project a09b4515-d035-4888-9074-90746a70f2aa, 2026-12-17T14:08:48.487Z, mode safe.

**5 green, 0 red, 0 skipped of 5**

| Suite | Green | Red | Skipped |
|---|---|---|---|
| events | 3 | 0 | 0 |
| secrets | 2 | 0 | 0 |

| Id | Area | Test | Result | Note |
|---|---|---|---|---|
| E1 | events | database trigger on a table: created, installed (state active), listed | green |  |
| M12 | M12 row event | a row insert runs the function once, under 5 s p95 (10 rows, signature checked by the function) | green | p50 3094 ms, p95 4842 ms (insert to delivered, polled every 200 ms) |
| E8 | events | clean-up: drop the test table | green |  |
| E1 | secrets | set a secret; list shows name + digest, never the value | green |  |
| E8 | logs | console.log and console.error lines are collected | green |  |
