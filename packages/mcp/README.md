# basefyio-mcp

Connects AI clients that start MCP servers as a local command (stdio) to the hosted
[basefyio](https://basefyio.com) MCP server. It has no dependencies and keeps nothing: each message
is sent to `https://api.basefyio.com/api/mcp` with your API token, and the answer is passed back.

If your client supports remote MCP servers with a header (Claude Code, Cursor, VS Code), connect it
to the endpoint directly instead; see [the docs](https://docs.basefyio.com/mcp).

## Setup

1. In the dashboard open **Account → API Tokens** and create a token. The **MCP (read-only)** preset
   gives an agent that cannot change anything. The token's permissions decide which tools it sees.
2. Add the server to your client, for example in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "basefyio": {
      "command": "npx",
      "args": ["-y", "basefyio-mcp"],
      "env": { "BASEFYIO_MCP_TOKEN": "bf_pat_..." }
    }
  }
}
```

That file then holds the token: keep it out of version control. Node.js 18.17 or newer is needed.

## Settings

| Variable | Meaning |
|---|---|
| `BASEFYIO_MCP_TOKEN` | API token (`bf_pat_...`). Required. Not accepted on the command line, where other programs could read it |
| `BASEFYIO_MCP_URL` or `--url` | Endpoint of a self-hosted installation, `https://<api host>/api/mcp`. `http` works for localhost only |

## Behaviour

- Messages for you go to stderr; stdout carries the protocol only. The token is never printed.
- A request is never repeated automatically, because a tool call may have changed data even when its
  answer was lost.
- Redirects are refused, so the token only goes to the endpoint you set.

MIT license.
