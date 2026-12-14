# Buildfyio project integration

A project can be linked to one Buildfyio project. The dashboard's **Integrations** page then
shows the Buildfyio project's recent deployments and can push the basefyio project's connection
variables to it. The connection is project-level only; there is no team-level Buildfyio
connection.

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
| PUT | `/buildfyio` | `{ orgId, projectId, token? }`; without `token` the stored one is reused (switch project) |
| GET | `/buildfyio` | `{ connected, orgId, projectId, projectName, framework, gitRepoFullName, productionBranch, dashboardUrl }` |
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
