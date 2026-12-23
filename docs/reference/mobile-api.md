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
the way signs nobody out. Limits of the refresh route, a minute: 30 for one token, 30 refused tokens and 300 refreshes
for one IP.

## Signing in

The app opens the dashboard in the system browser sheet, so password, social sign-in, MFA and passkeys work there and
the app never sees a password. No token appears in a URL.

1. The app makes a nonce of 32 random bytes (lower-case hex), keeps it, and calls `POST /api/auth/mobile/start` with it,
   `platform`, `deviceName` and `appVersion`. The answer has `state` and `authorizeUrl`; the request lives 15 minutes.
2. The app opens `authorizeUrl` (`https://<dashboard>/mobile-authorize?state=…`). The user signs in and chooses Allow or Deny.
3. The browser ends at `https://<dashboard>/mobile-callback?code=…`, or `?error=access_denied`. That address is fixed; a
   caller cannot choose it. The app receives it as an associated domain (iOS) or App Link (Android). Where the system
   does not hand it over, the page offers an "Open the app" button to `basefyio://auth/callback?code=…`. Another app could
   claim that scheme, and would hold a code it cannot use without the nonce.
4. The app calls `POST /api/auth/mobile/exchange` with `code` and `nonce`. A code works once, for 5 minutes, and a wrong
   nonce spends it.

The device normally gets an offline session of its own (30 days idle). When Keycloak cannot create one, the app shares the
dashboard's session, as `basefyio login` does.

| Code | Status | Meaning |
|---|---|---|
| `invalid_nonce` | 400 | The nonce is not 64 lower-case hex characters |
| `login_request_expired` | 404 | The state is unknown, expired or already answered |
| `login_code_invalid` | 404 | The code is unknown, expired or used, or the nonce is wrong. Start again |

`exchange` also takes an optional `device` (`id`, `model`, `osVersion`, `locale`, `timezone`) and answers with `deviceId`.
Keep that id, also after signing out, and send it as `device.id` next time: the device then keeps its entry in the list.

**Signing out** is `DELETE /api/mobile/v1/devices/<deviceId>`, not `POST /api/auth/logout`: the device's session can carry the
id of the browser session it was made from, and the logout route would sign that browser out too. A signed-out device
cannot refresh any more. Its last access token is refused at once, unless a browser session with the same id is still open;
then it works until it expires. A device on the shared session answers `sessionEnded: false`: that session ends on the dashboard.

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
| `DELETE /api/mobile/v1/devices/:id` | Signs the device out. 503: nothing changed, try again |

An unknown, signed-out or foreign device is 404 `device_not_found`. Devices are the table `devices`; a push token belongs to
one entry at a time, the last that registered it. Nothing sends push notifications yet.

Home and projects follow the web routes' access rules: 403 for a team the user is not in, 404 for an unknown project.
`home.usage` is left out when the user's role may not see billing, `home.platform` when the status cannot be read.
Notifications have no stored severity yet, so it follows from their type: the warning before a project in the trash is
deleted counts as `warning`, everything else as `info`, nothing as `critical`.
A frozen organization gets 403 `ACCOUNT_FROZEN` on home and projects, as on the web; bootstrap and devices stay open.
