# basefyio-cli

Manage your [basefyio](https://basefyio.com) projects from the terminal.

## Install

```bash
npm install -g basefyio-cli
```

The command is `basefyio`, with `bf` as a shortcut.

## Quick start

```bash
basefyio login     # sign in through the browser
basefyio link      # link the current directory to an existing project
basefyio status    # connection info and keys (masked unless --show-keys)
```

Use `basefyio init` instead of `link` to create a new project.

`link` and `init` write project credentials to `.env` in the current directory.
Keep that file out of version control.

## Commands

| Command | What it does |
| --- | --- |
| `login`, `logout` | Sign in or out |
| `upgrade` | Update the CLI to the latest published version |
| `init`, `link`, `unlink` | Create, link or unlink a project |
| `status` | Show the linked project's connection info and keys |
| `projects`, `projects:create`, `projects:delete <id>` | List, create or delete projects |
| `db push`, `db pull`, `db diff`, `db dump`, `db seed`, `db reset` | Work with the database schema and data (`db reset` drops all tables) |
| `db execute` | Run a SQL file (`--file`) or a query (`--query`) |
| `db vector status`, `enable`, `disable` | Turn pgvector on or off |
| `db rotate-password` | Rotate the database password |
| `db roles list`, `create`, `reset-password`, `drop` | Manage extra database roles |
| `inspect` | Show tables, columns, sizes and row counts |
| `gen types`, `gen client` | Generate TypeScript types or an API client |
| `migration new`, `up`, `down`, `status` | Manage migrations |
| `storage buckets`, `create-bucket`, `delete-bucket`, `status` | Manage storage buckets |
| `storage keys`, `create-key`, `revoke-key` | Manage S3 access keys |
| `functions new`, `deploy`, `list`, `versions`, `rollback`, `delete` | Create, deploy and manage Functions; `deploy --dir` also reads an existing `supabase/functions/<name>` (its `verify_jwt` from `supabase/config.toml`) |
| `functions invoke`, `logs`, `secrets list/set/unset/import` | Call a function with the project key, read its logs (`--tail`), manage its server-side secrets |
| `backup create`, `list`, `status`, `download` | Export the project and manage its backups |
| `restore <target>` | Restore from a local archive or a cloud backup |
| `logs` | Show SQL audit logs |
| `secrets list`, `set`, `unset` | Edit the local `.env` variables |

Run `basefyio <command> --help` for the options of each command.

## Links

- Source: <https://github.com/talyaglobal/basefyio/tree/main/packages/cli>
- Issues: <https://github.com/talyaglobal/basefyio/issues>

## License

MIT
