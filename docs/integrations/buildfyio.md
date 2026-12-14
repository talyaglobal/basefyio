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

A team can store one Buildfyio API token (`teams.buildfyio_token`, same field-crypto encryption;
`teams.buildfyio_user` keeps the account email for display). Migration
`20261217120000_team_buildfyio_integration` (two nullable columns).

Under `/api/team-integrations/:teamId`:

| Method | Path | Notes |
|---|---|---|
| GET | `/buildfyio/status` | `{ connected, user? }`, never the token. Team members. |
| POST | `/buildfyio/connect` | `{ token }`, checked with `GET /auth/me` first. `canManageIntegrations`. |
| DELETE | `/buildfyio` | Clears the token. `canManageIntegrations`. |
| GET | `/buildfyio/projects` | `{ orgs, orgId, projects }` with the team token; `?orgId=`. Team members. |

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
| POST | `/buildfyio/sync-env` | `{ synced, created, updated, keys }` |

## Env sync

Same variables as the Vercel sync: `NEXT_PUBLIC_BASEFYIO_URL`, `NEXT_PUBLIC_BASEFYIO_ANON_KEY`,
`BASEFYIO_SERVICE_ROLE_KEY`, `DATABASE_URL`, `DIRECT_URL`, `PROJECT_ID`. Each is written to the
`production`, `preview` and `development` targets. A target's own row (no branch override, no
custom environment, no component) is updated in place with `PATCH .../env/:envId`; a missing one
is created with `POST .../env` (`{ key, value, target, secret }`). The service key and both
database URLs are created with `secret: true`. Failures are collected per variable and target
and answered as one 502 naming each of them.

Activity kinds: `integration.buildfyio_connected`, `integration.buildfyio_disconnected`,
`integration.buildfyio_env_synced`.
