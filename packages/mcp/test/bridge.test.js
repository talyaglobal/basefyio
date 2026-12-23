import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_URL, readConfig } from '../src/bridge.js';

const BIN = fileURLToPath(new URL('../src/index.js', import.meta.url));
const TOKEN = 'bf_pat_test_only';
const seen = [];
let server;
let url;

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const message = JSON.parse(body);
      seen.push({ headers: req.headers, message });
      const json = (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const { id, method } = message;
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { statusCode: 401, message: 'Invalid, revoked or expired API token' });
      if (method === 'initialize') return json(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
      if (method === 'tools/list') return json(200, { jsonrpc: '2.0', id, result: { tools: [{ name: 'çok — satır\u2028' }] } });
      if (method === 'sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { sse: true } })}\n\n`);
      }
      if (method === 'html') {
        res.writeHead(502, { 'Content-Type': 'text/html' });
        return res.end('<h1>Bad gateway</h1>');
      }
      if (method === 'redirect') {
        res.writeHead(307, { Location: '/elsewhere' });
        return res.end();
      }
      if (method === 'hang') return undefined;
      return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/api/mcp`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

/** Runs the command with `lines` on stdin; answers by id, plus the raw output. */
function run(lines, { env = {}, args = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, BASEFYIO_MCP_TOKEN: TOKEN, BASEFYIO_MCP_URL: url, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      let messages = [];
      try {
        messages = out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        // --help prints text
      }
      resolve({ code, out, err, messages, byId: new Map(messages.map((m) => [m.id, m])) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  });
}
const req = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });

test('forwards requests with the token and writes one answer per line', async () => {
  seen.length = 0;
  const r = await run([req(1, 'initialize'), { jsonrpc: '2.0', method: 'notifications/initialized' }, req('two', 'tools/list'), req(3, 'nope')]);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  assert.equal(r.messages.length, 3);
  assert.equal(r.byId.get(1).result.protocolVersion, '2025-06-18');
  assert.equal(r.byId.get('two').result.tools[0].name, 'çok — satır\u2028');
  assert.equal(r.byId.get(3).error.code, -32601);
  assert.deepEqual(seen.map((s) => s.message.method).sort(), ['initialize', 'nope', 'tools/list']);
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.match(seen[0].headers.accept, /application\/json, text\/event-stream/);
});

test('reads an event-stream answer and reports refusals, proxy pages and redirects as errors', async () => {
  const r = await run([req(1, 'sse'), req(2, 'html'), req(3, 'redirect')]);
  assert.deepEqual(r.byId.get(1).result, { sse: true });
  assert.match(r.byId.get(2).error.message, /answered 502/);
  assert.match(r.byId.get(3).error.message, /Could not reach basefyio/);
  const refused = await run([req(1, 'tools/list')], { env: { BASEFYIO_MCP_TOKEN: 'bf_pat_other' } });
  assert.match(refused.byId.get(1).error.message, /answered 401: Invalid, revoked or expired API token/);
  assert.ok(!(refused.out + refused.err).includes('bf_pat_other'));
});

test('a cancelled request ends without an answer', async () => {
  const r = await run([req(7, 'hang'), { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.messages, []);
});

test('answers bad input with a protocol error and keeps going', async () => {
  const r = await run(['{oops', '[]', req(1, 'tools/list')]);
  assert.deepEqual(r.messages.filter((m) => m.id === null).map((m) => m.error.code), [-32700, -32600]);
  assert.ok(r.byId.get(1).result);
});

test('refuses to start without a usable token or endpoint, and never prints the token', async () => {
  for (const [env, args, message] of [
    [{ BASEFYIO_MCP_TOKEN: '' }, [], /set BASEFYIO_MCP_TOKEN/],
    [{ BASEFYIO_MCP_TOKEN: 'eyJhbGci' }, [], /must start with bf_pat_/],
    [{ BASEFYIO_MCP_URL: 'http://example.com/api/mcp' }, [], /must use https/],
    [{}, ['bf_pat_on_the_command_line'], /unknown argument/],
  ]) {
    const r = await run([], { env, args });
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, message);
    assert.ok(!r.err.includes('eyJhbGci') && !r.err.includes('command_line'));
  }
});

test('--help and --version need no token; the hosted endpoint is the default', async () => {
  assert.match((await run([], { args: ['--help'], env: { BASEFYIO_MCP_TOKEN: '' } })).out, /Usage: basefyio-mcp/);
  assert.match((await run([], { args: ['--version'], env: { BASEFYIO_MCP_TOKEN: '' } })).out, /^\d+\.\d+\.\d+\n$/);
  assert.equal(readConfig([], { BASEFYIO_MCP_TOKEN: TOKEN }).url, DEFAULT_URL);
  assert.equal(readConfig(['--url=http://localhost:4000/api/mcp'], { BASEFYIO_MCP_TOKEN: TOKEN }).url, 'http://localhost:4000/api/mcp');
});
