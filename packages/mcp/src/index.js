#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { DEFAULT_URL, readConfig, runBridge } from './bridge.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `basefyio-mcp ${version}
Connects an MCP client that speaks stdio to the hosted basefyio MCP server.

Usage: basefyio-mcp [--url <endpoint>]

Environment:
  BASEFYIO_MCP_TOKEN   API token (bf_pat_...), from Account > API Tokens. Required.
  BASEFYIO_MCP_URL     Endpoint. Default ${DEFAULT_URL}

The token's permissions decide which tools the agent sees. Docs: https://docs.basefyio.com/mcp
`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(HELP);
} else if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${version}\n`);
} else {
  try {
    const config = readConfig(args, process.env);
    // The client went away: there is nobody left to answer.
    process.stdout.on('error', () => process.exit(0));
    await runBridge({ ...config, version, input: process.stdin, output: process.stdout });
  } catch (err) {
    // stdout belongs to the protocol; everything for a person goes to stderr.
    process.stderr.write(`basefyio-mcp: ${err.message}\n`);
    process.exitCode = 1;
  }
}
