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
- Rate limit: 300 requests a minute per route, counted per signed-in user, because mobile carriers put many phones
  behind one IP. Without a valid token the client's IP counts, as everywhere else.

Every failure has the same shape, and `code` is always present and stable:

```json
{ "statusCode": 426, "code": "upgrade_required", "message": "…", "details": { "platform": "ios", "minimumVersion": "1.2.0" }, "timestamp": "…" }
```

General codes: `invalid_request`, `validation_failed`, `unauthorized`, `forbidden`, `not_found`, `conflict`,
`rate_limited`, `unavailable`, `internal_error`. Codes the services set themselves (for example `ACCOUNT_FROZEN`)
are passed on as they are.

**Sessions.** On 401 an app refreshes once (`POST /api/auth/refresh`, storing the refresh token that comes back) and
repeats the request. Only a refresh answered 400 or 401 ends the session; 429, 5xx and network failures never do.

## Routes

| Route | What it returns |
|---|---|
| `GET /api/mobile/v1/bootstrap` | Supported versions, feature flags, the user and their teams |
