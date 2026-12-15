# Deploying functions from CI

Deploy every function of a repository from a CI job with an API token, no login and no browser.

## 1. Create a deploy token

In the dashboard, **Account → API Tokens → Create Token**:

- **Scopes:** `functions:read`, `functions:write` and `secrets:write`. A deploy needs both write
  scopes because the deployed code runs with the project's service key and secrets. Add nothing
  else.
- **Team:** restrict the token to the team that owns the project.
- **Expiry:** as short as your rotation allows (for example 90 days); roll it before it ends.

Store the token as a CI secret named `BASEFYIO_ACCESS_TOKEN`, and the project id (Project →
Settings) as `BASEFYIO_PROJECT_ID`. The token is shown once; if it leaks, revoke it under
**API Tokens** and create a new one.

## 2. The job

The repository holds `basefyio/functions/<name>/` per function and, optionally,
`basefyio/functions/_shared/` for shared code. `basefyio functions deploy` with no name deploys
every function and exits non-zero if any build fails, so the job fails with it.

GitHub Actions:

```yaml
name: Deploy functions
on:
  push:
    branches: [main]
    paths: ['basefyio/functions/**']

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Deploy
        env:
          BASEFYIO_ACCESS_TOKEN: ${{ secrets.BASEFYIO_ACCESS_TOKEN }}
        run: npx --yes basefyio-cli@latest functions deploy --project "${{ secrets.BASEFYIO_PROJECT_ID }}"
```

Any other CI works the same way: Node.js 18 or later, the two variables, one command. To deploy
one function, name it (`functions deploy hello`). To build without switching traffic, add
`--no-activate` and activate later with `functions rollback <name> <version>`.

## What the token can and cannot do

- With `BASEFYIO_ACCESS_TOKEN` set, the CLI uses only that token: it never reads, refreshes or
  overwrites a saved login, and never opens a browser. A refused token (revoked, expired) ends the
  command with exit code 1.
- `BASEFYIO_API_URL` (only read together with the token) points the CLI at another server, for
  example a self-hosted one.
- Function secrets are not part of a deploy. Set them once with `functions secrets set` or in the
  dashboard; a CI job that also sets secrets needs no extra scope (`secrets:write` is already
  there).
- A lockfile is honoured: commit `deno.lock` next to the function's `deno.json` and the build
  installs exactly the pinned versions, or fails if the lockfile does not match the imports.
