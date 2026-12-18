# Buildfyio integration

A project can be linked to one Buildfyio project. The dashboard's **Integrations** page then
shows the Buildfyio project's recent deployments and can push the basefyio project's connection
variables to it. The token can be the project's own or the team's Buildfyio connection
(Team → Integrations); the project's own token always wins.

## Token

The user pastes a Buildfyio API token (`bfy_...`, created in Buildfyio under
**Settings → API tokens**). Permissions it needs: `read` (workspaces, projects, deployments) and
`env:write` (create and update variables; it also lists them).

- Stored in `projects.buildfyio_token`, encrypted with the field-crypto helper (`enc:v1:`,
  AES-256-GCM, key `DB_CRED_ENC_KEY`). Without the key, connecting answers 400 instead of
  storing the token in clear.
- Never returned: not by the status route, not by `GET /api/projects/:id` (it is in
  `PROJECT_SECRET_FIELDS`), and it is redacted from project exports.
- The picker sends a newly typed token in the `X-Buildfyio-Token` header, never in a URL.
- Connecting checks the token with `GET /auth/me`, that the chosen workspace is one of its
  `orgs`, and that the chosen project is in that workspace's project list.

## Team connection

A team can store one Buildfyio connection (`teams.buildfyio_token`, same field-crypto encryption;
`teams.buildfyio_user` keeps the account email for display), made with **Connect with Buildfyio**
(OAuth) or a pasted API token. Migrations `20261217120000_team_buildfyio_integration` and
`20261218120000_team_buildfyio_oauth` (nullable columns `buildfyio_refresh_token` (encrypted),
`buildfyio_token_expires_at`, `buildfyio_auth_method` = `oauth` | `token`).

Under `/api/team-integrations/:teamId`:

| Method | Path | Notes |
|---|---|---|
| GET | `/buildfyio/status` | `{ connected, user?, method?, reason?, oauthConfigured }`, never a token. `reason: 'reconnect_required'` when Buildfyio ended an OAuth grant. Team members. |
| GET | `/buildfyio/connect-url` | `{ url }`: the Buildfyio authorize URL. 400 when `BUILDFYIO_OAUTH_CLIENT_ID` is empty. `canManageIntegrations`. |
| POST | `/buildfyio/connect` | `{ token }`, checked with `GET /auth/me` first. `canManageIntegrations`. |
| DELETE | `/buildfyio` | Revokes an OAuth grant on Buildfyio (best effort), then clears every column. `canManageIntegrations`. |
| GET | `/buildfyio/projects` | `{ orgs, orgId, projects }` with the team token; `?orgId=`. Team members. |

### Connect with Buildfyio (OAuth)

Buildfyio's OAuth 2.1 server (metadata: `https://api.buildfyio.com/.well-known/oauth-authorization-server`),
basefyio as a public client: PKCE S256, no client secret.

- `connect-url` makes a PKCE verifier and challenge on the server. The verifier, team, user and
  return address are sealed with field-crypto (AES-256-GCM) into `state`, valid 15 minutes; the
  URL carries only the challenge. Scopes asked for: `read env:read env:write` (what the
  integration calls; no `deploy`).
- `GET /api/team-integrations/buildfyio/callback` (unauthenticated, like the GitHub one) opens the
  state, re-checks that its user still has `canManageIntegrations`, exchanges the code at
  `/v1/mcp/token` with the verifier, reads the account with `GET /auth/me`, stores the access
  token, the refresh token (both encrypted) and the expiry, and redirects to
  `/dashboard/team?buildfyio_connected=1#integrations` or `?buildfyio_error=` `invalid_state`,
  `cancelled`, `no_code`, `forbidden`, `not_configured` or `oauth_failed`.
- Redirect URI to register on Buildfyio: `${PUBLIC_API_URL}/api/team-integrations/buildfyio/callback`.
- Refresh: every use of the team token goes through `BuildfyioTeamTokenService` (`getTeamToken`,
  `retryOnUnauthorized`). It refreshes when the access token expires within 60 s, or once when
  Buildfyio answers 401. Buildfyio rotates refresh tokens and revokes the whole grant when a spent
  one is sent again, so the refresh runs under a Postgres advisory lock on the team
  (`pg_advisory_xact_lock(hashtext('buildfyio-team-token:<teamId>'))`), re-reads the stored pair
  after taking it (another pod may have refreshed already), and stores the new pair in the same
  transaction before the token is used. Connect, token connect and disconnect take the same lock.
- `invalid_grant` (revoked in Buildfyio Settings -> API tokens, or a refresh token unused for 30
  days) clears the tokens and keeps `buildfyio_auth_method = 'oauth'`: status answers
  `connected: false, reason: 'reconnect_required'` and the card offers **Reconnect**. Network or
  5xx failures leave the stored pair alone.
- Replacing an OAuth connection (a new sign-in or a pasted token) and disconnecting revoke the old
  grant at `/v1/mcp/revoke` (best effort; a pasted token is the user's own and is not revoked).

Project fallback: the project routes resolve the token as *project token, else team token*.
Connecting a project without a typed token keeps its stored token, or links through the team
connection and stores **no** token on the project. So disconnecting the team only unlinks the
projects that used it (their status reads `connected: false`); projects with their own token are
untouched. The project status carries `tokenSource: 'project' | 'team'`.

## Configuration

| Variable | Default | Use |
|---|---|---|
| `BUILDFYIO_API_URL` | `https://api.buildfyio.com/v1` | REST base URL. Server config only (no SSRF: a request never picks the host; ids are checked against `^[A-Za-z0-9_-]{1,128}$` before they enter a path). |
| `BUILDFYIO_APP_URL` | `https://buildfyio.com` | Dashboard origin for the "View" link (`/dashboard/projects/<slug>`). |
| `BUILDFYIO_OAUTH_CLIENT_ID` | empty | Client id registered on Buildfyio for "Connect with Buildfyio". Empty: the team card offers only the API token option. The OAuth endpoints are `${BUILDFYIO_API_URL}/mcp/{authorize,token,revoke}`. |

## Routes

Under `/api/projects/:projectId/integrations`, dashboard session or platform token with the
`integrations:read` / `integrations:write` scope.

| Method | Path | Notes |
|---|---|---|
| PUT | `/buildfyio` | `{ orgId, projectId, token? }`; without `token` the stored one is reused (switch project), else the team connection |
| GET | `/buildfyio` | `{ connected, orgId, projectId, projectName, framework, gitRepoFullName, productionBranch, dashboardUrl, tokenSource }` |
| DELETE | `/buildfyio` | Clears the token, workspace and project ids |
| GET | `/buildfyio/projects` | `{ orgs, orgId, projects }`; `?orgId=` picks the workspace |
| GET | `/buildfyio/deployments` | Latest 20: `{ id, status, env, url, commitMessage, commitSha, branch, createdAt }` |
| POST | `/buildfyio/sync-env` | `{ synced, created, updated, keys, skipped, notice? }`; `skipped` lists the credential variables left out for a caller who may not reveal credentials |

## Env sync

Same variables as the Vercel sync: `NEXT_PUBLIC_BASEFYIO_URL`, `NEXT_PUBLIC_BASEFYIO_ANON_KEY`,
`BASEFYIO_SERVICE_ROLE_KEY`, `DATABASE_URL`, `DIRECT_URL`, `PROJECT_ID`. Each is written to the
`production`, `preview` and `development` targets. A target's own row (no branch override, no
custom environment, no component) is updated in place with `PATCH .../env/:envId`; a missing one
is created with `POST .../env` (`{ key, value, target, secret }`). The service key and both
database URLs are created with `secret: true`. Failures are collected per variable and target
and answered as one 502 naming each of them.

The service key and both database URLs are pushed only for a caller who may reveal the project's
credentials (owner, admin, or a role with `canResetDbPassword`; a platform API token also needs
`secrets:read`); anyone else syncs the three public variables. Linking a project (`PUT /buildfyio`)
needs `canManageIntegrations`.

Activity kinds: `integration.buildfyio_connected`, `integration.buildfyio_disconnected`,
`integration.buildfyio_env_synced`.
