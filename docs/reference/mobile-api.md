# Mobile API

The API of the basefyio mobile apps. It is **off by default**: until `MOBILE_API_ENABLED=true`
([configuration](configuration.md#mobile-apps)) every route on this page answers 404.

Installed apps stay on phones for months, so they do not call the dashboard's routes, which change
often. They call `/api/mobile/v1`, a versioned surface of thin controllers over the same services and
the same permission checks (`apps/platform-api/src/modules/mobile`).

## The contract

`apps/mobile/contract/platform-mobile.openapi.json` describes the surface; the apps' clients are
generated from it. It is generated from the code and committed:

```bash
cd apps/platform-api
npm run openapi:mobile         # write the file (needs no database or Keycloak)
npm run openapi:mobile:check   # fail when the committed file is out of date
```

CI runs the check and `scripts/check-mobile-contract.sh`, which fails on a change that would break an
installed app (a removed field, a new required parameter). No route serves the document.

## Every request

- `Authorization: Bearer <access token>` of a signed-in session. Personal API tokens (`bf_pat_…`) are refused with 403.
- `X-Basefyio-Client: ios/1.0.0 (12)` or `android/1.0.0 (12)`: platform, version, build. Missing or malformed: 400
  `client_header_required`. Older than the supported minimum: 426 `upgrade_required`, with `details.minimumVersion`.
- Rate limit: 300 requests a minute per route, then 429 with `Retry-After`. Counted per signed-in user, because mobile
  carriers put many phones behind one IP; without a valid token the client's IP counts.

Every failure has the same shape, and `code` is always present and stable:

```json
{ "statusCode": 426, "code": "upgrade_required", "message": "…", "details": { "platform": "ios", "minimumVersion": "1.2.0" }, "timestamp": "…" }
```

General codes: `invalid_request`, `validation_failed`, `unauthorized`, `forbidden`, `not_found`, `conflict`,
`rate_limited`, `unavailable`, `internal_error`. Codes the services set themselves (for example `ACCOUNT_FROZEN`)
are passed on as they are.

**Sessions.** On 401 an app refreshes once (`POST /api/auth/refresh`, storing the refresh token that comes back) and
repeats the request. Only a refresh answered 400 or 401 ends the session; 429, 5xx and network failures never do.
Refresh tokens do not rotate (Keycloak's `revokeRefreshToken` is off): the one before still works, so an answer lost on
the way signs nobody out. Limits of the refresh route, a minute: 30 for one token, 300 refreshes for one IP, and 30
for one IP with tokens that are refused or have not worked before. A token that has worked in the last 7 days does not
count towards the last one, so bad tokens from the same IP do not stop it. The dashboard uses this route too, so its
429 has the dashboard's code, `RATE_LIMITED`.

## Signing in

The app opens the dashboard in the system browser sheet, so password, social sign-in, MFA and passkeys work there and
the app never sees a password. No token appears in a URL.

1. The app makes a nonce of 32 random bytes (lower-case hex), keeps it, and calls `POST /api/auth/mobile/start` with it,
   `platform`, `deviceName` and `appVersion`. The answer has `state` and `authorizeUrl`; the request lives 15 minutes.
2. The app opens `authorizeUrl` (`https://<dashboard>/mobile-authorize?state=…`). The user signs in and chooses Allow or Deny.
3. After Allow the user proves once more who they are, in the one way the dashboard's own sign-in accepts for the
   account. This makes the session of the phone:
   - an account with a linked Google or GitHub account goes there. It is never asked for a password, also when it has
     one: the dashboard does not accept it either;
   - any other account enters its password, and the authenticator code when it has one (three tries). After four failed
     sign-ins in a row, here or on the dashboard, the page asks for the same human check as the sign-in page first
     (Turnstile, or a small sum without it).
4. The browser ends at `https://<dashboard>/mobile-callback?code=…`, or `?error=…`. That address is fixed; a caller
   cannot choose it. The app receives it as an associated domain (iOS) or App Link (Android).
5. The app calls `POST /api/auth/mobile/exchange` with `code` and `nonce`. A code works once, for 2 minutes, and a wrong
   nonce spends it. When the session was ended while the code waited ("Sign out of all devices", a new password), the
   answer is `login_code_invalid` too, and no device is added.

Limits, a minute for one IP: 120 each for `start` and `exchange`, then 429 `rate_limited` with `Retry-After`. That
answer to `exchange` does not spend the code: send it again after that time.

`expiresIn` in the answer is what is left of the access token at that moment.

| Code | Status | Meaning |
|---|---|---|
| `invalid_nonce` | 400 | The nonce is not 64 lower-case hex characters |
| `login_request_expired` | 404 | The state is unknown, expired or already answered |
| `login_code_invalid` | 404 | The code is unknown, expired or used, or the nonce is wrong. Start again |

| `error` in the callback | Meaning |
|---|---|
| `access_denied` | The user chose Deny, or cancelled at Google or GitHub |
| `account_locked` | Ten failed sign-ins; the account is locked for 30 minutes. Only an account that signs in by password can be |
| `too_many_attempts` | Three wrong passwords in this sign-in |
| `wrong_account` | Google or GitHub answered with another account than the one on the dashboard |
| `no_sign_in_method` | The account has no password, or its linked providers are switched off on this installation |
| `session_not_created` | Keycloak gave no session that is the phone's alone. Start again |

`exchange` also takes an optional `device` (`id`, `model`, `osVersion`, `locale`, `timezone`) and answers with `deviceId`.
Keep that id, also after signing out, and send it as `device.id` next time: the device then keeps its entry in the list.
Keep the one of every answer: when the former session of the device could not be ended, it stays listed under the old id
and this sign-in gets a new one. A user has up to 50 signed-in devices; one more signs the longest unused one out. One that
could not be signed out stays listed, and the next sign-in tries again.

The first sign-in of a device (no `device.id`, or one that is not of this user) sends the user the sign-in notice by
e-mail, with the device, the time and the IP address, when either of the two sign-in notices is on in their settings. The
audit log records `user.device.signed_in` and `user.device.signed_out`.

### The session of a device

A device always has an offline session of its own (30 days idle) or the sign-in fails. It never shares the dashboard's:

- Signing out of the dashboard does not sign the phone out, and the other way round.
- `DELETE /api/mobile/v1/devices/<deviceId>` ends the session and refuses its access token at once. It is also how the app
  signs itself out; `POST /api/auth/logout` would leave the device in the list. `sessionEnded: false` means the session had
  ended before. The refusal of the access token is written first. A 503 means the device may still be signed in: it stays
  in the list, and the user tries again. Its access token works on when Keycloak refused to end the session. When it is
  not known whether Keycloak ended it (no answer in time), the token stays refused until it would have expired; the app
  gets 401, also with a refreshed token of that session. (Like every session check, this lets a token pass while Redis
  does not answer.)
- "Sign out of all devices", a password change or reset, and a deactivated account end every device session, also one
  under another Keycloak account of the same user. Those devices leave the list and lose their push token. A device whose
  session could not be ended loses its push token and stays listed, and the first two say so (`sessionsRevoked: false`).
  `currentSessionEnded: true` beside it means that the browser's own session is over: it goes to the sign-in page, which
  says that a device is left. "Sign out of all devices" answers 503 only when the account's own sessions could not be
  ended. A device that signs in at that moment, after the sessions were read, stays signed in.

`basefyio login` works differently: it takes a session from the browser without a question, and Keycloak gives that one
the id of the browser's session. The phone does not use that way for this reason.

When Google or GitHub makes the session, the browser's own Keycloak session is ended first. A dashboard that was signed in
through it asks for a new sign-in once its access token runs out (30 minutes or more), and until then "Sign out of all
devices" pressed elsewhere does not reach that token.

The session must also have started within 30 seconds before the browser comes back from the provider. A dashboard sign-in
through the same provider in another tab, while the sign-in of the phone is open, starts a browser session that Keycloak
may answer from; it fails with `session_not_created` instead of sharing that session, unless the other sign-in was within
those 30 seconds.

### What protects the sign-in, and what does not

- An intercepted code is useless without the nonce. That helps only when the real app started the sign-in: an app that
  starts one itself has its own nonce, and gets full access when the user allows it. So the page says so, shows the device
  and the time, and asks the user to allow only what they just started.
- For the same reason the callback is an https address. iOS, and Android 12 and later, open it only in an app that the
  association files of the dashboard name, else in the browser (Android: unless the user allowed another app in the
  system settings). On Android 11 and older an app they do not name can still offer itself for the
  address, and the user may pick it in the chooser. It then has the code but not the nonce, so the code is useless to it,
  unless that app started the sign-in itself: the first point applies.
- Both pages send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and the callback page takes the code out
  of the address and the history entry at once.
- `MOBILE_CUSTOM_SCHEME_FALLBACK=true`
  ([configuration](configuration.md#admin-ui)) adds an "Open the app" button to
  `basefyio://auth/callback`, for simulators and local work. Any app can claim that scheme: keep it off in production.
- `start` does not prove that the real app calls it. App Attest (iOS) and Play Integrity (Android) could, and are not built.
- Script running on the dashboard (XSS) could start and allow a request itself. An account that signs in by password is
  protected by the password step, unless the user types it into that page. An account with a linked Google or GitHub
  account is not, also when it has a password: the provider may answer without asking again. Such a device is in the device list and can be signed out there.
- A code that is never exchanged leaves a session nobody holds. It ends after 30 idle days, or with "Sign out of all
  devices". It is not in the device list. The same goes for a sign-in through Google or GitHub that ends with
  `session_not_created` because the session is, or could be, a browser's: ending it would sign that browser out, so only
  the token is dropped. The API logs `dropped without ending its session`.

These routes need no `X-Basefyio-Client` header. The dashboard serves the two association files
(`/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`) once
[their variables](configuration.md#admin-ui) are set; they claim `/mobile-callback` only.

## Routes

| Route | What it returns |
|---|---|
| `POST /api/auth/mobile/start` | The page to open for a sign-in |
| `POST /api/auth/mobile/exchange` | The session of this device |
| `GET /api/mobile/v1/bootstrap` | Supported versions, feature flags, the user and their teams |
| `GET /api/mobile/v1/home?teamId=` | Project counts by state, unread notifications by severity, plan usage, platform status |
| `GET /api/mobile/v1/projects` | Projects of all the user's teams, or of one with `?teamId=`; without deactivated ones |
| `GET /api/mobile/v1/projects/:id` | One project |
| `GET /api/mobile/v1/devices` | The user's signed-in devices |
| `PUT /api/mobile/v1/devices/:id/push-token` | Sets (or with null removes) the push token. Call it at every app start |
| `DELETE /api/mobile/v1/devices/:id` | Signs the device out. 503: it stays listed, try again |

An unknown, signed-out or foreign device is 404 `device_not_found`. Devices are the table `devices`; a push token belongs to
one signed-in entry at a time, the last that registered it; the database enforces it. Nothing sends push notifications yet.

Home and projects follow the web routes' access rules: 403 for a team the user is not in, 404 for an unknown project.
`home.usage` is left out when the user's role may not see billing, `home.platform` when the status cannot be read.
Notifications have no stored severity yet, so it follows from their type: the warning before a project in the trash is
deleted counts as `warning`, everything else as `info`, nothing as `critical`.
A frozen organization gets 403 `ACCOUNT_FROZEN` on home and projects, as on the web; bootstrap and devices stay open.
