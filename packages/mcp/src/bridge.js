import { createInterface } from 'node:readline';

export const DEFAULT_URL = 'https://api.basefyio.com/api/mcp';
/** Longer than any tool runs on the server, so its own answer arrives first. */
const REQUEST_TIMEOUT_MS = 180_000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The endpoint and token from the command line and the environment. Throws with a message for a person. */
export function readConfig(args, env) {
  let url = env.BASEFYIO_MCP_URL || DEFAULT_URL;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url' && args[i + 1]) url = args[++i];
    else if (args[i].startsWith('--url=')) url = args[i].slice('--url='.length);
    // Not echoed: it could be a token passed by mistake, and stderr often ends up in a log file.
    else throw new Error('unknown argument. See basefyio-mcp --help. The token goes in BASEFYIO_MCP_TOKEN, not on the command line.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('the endpoint is not a valid URL.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname))) {
    throw new Error('the endpoint must use https, because the token is sent to it (http is accepted for localhost only).');
  }
  const token = (env.BASEFYIO_MCP_TOKEN ?? '').trim();
  if (!token) throw new Error('set BASEFYIO_MCP_TOKEN to an API token (bf_pat_...) from Account > API Tokens.');
  if (!/^bf_pat_[\x21-\x7e]+$/.test(token)) {
    throw new Error('BASEFYIO_MCP_TOKEN is not an API token; it must start with bf_pat_ (a project key does not work here).');
  }
  return { url: parsed.href, token };
}

const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** The JSON-RPC message in an answer: a JSON body, or the last message of an event stream. */
function parseAnswer(contentType, text) {
  if (!/text\/event-stream/i.test(contentType)) return JSON.parse(text);
  const messages = text
    .split(/\r?\n\r?\n/)
    .map((event) => event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
    .filter(Boolean);
  return JSON.parse(messages[messages.length - 1]);
}

/**
 * Reads one JSON-RPC message per line from `input`, sends each request to the hosted server and writes the answer
 * to `output`. The server is stateless, so a notification has nothing to reach there: a cancellation stops the
 * request here, any other one is dropped. A request is never sent twice: a tool call may have changed data even
 * when its answer was lost. Resolves when `input` has ended and every answer is written.
 */
export async function runBridge({ url, token, version, input, output, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const running = new Map();
  let protocolVersion = null;
  const write = (message) => output.write(`${JSON.stringify(message)}\n`);

  async function forward(message, controller) {
    const { id } = message;
    const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        // A redirect would carry the token to another address.
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'User-Agent': `basefyio-mcp/${version}`,
          ...(protocolVersion && message.method !== 'initialize' ? { 'MCP-Protocol-Version': protocolVersion } : {}),
        },
        body: JSON.stringify(message),
      });
      const text = await res.text();
      let answer = null;
      try {
        answer = parseAnswer(res.headers.get('content-type') ?? '', text);
      } catch {
        // Not JSON: a proxy's error page, reported by status below.
      }
      if (answer?.jsonrpc === '2.0' && ('result' in answer || 'error' in answer)) {
        if (message.method === 'initialize' && answer.result?.protocolVersion) protocolVersion = answer.result.protocolVersion;
        return write({ ...answer, id });
      }
      const detail = typeof answer?.message === 'string' ? answer.message : 'unexpected answer';
      write(failure(id, -32000, `basefyio answered ${res.status}: ${detail}`));
    } catch (err) {
      if (controller.signal.reason === 'cancelled') return;
      const why =
        controller.signal.reason === 'timeout' ? `no answer within ${Math.round(timeoutMs / 1000)} s` : err?.cause?.message ?? err?.message ?? String(err);
      write(failure(id, -32000, `Could not reach basefyio: ${why}. If this was a write, check whether it took effect before repeating it.`));
    } finally {
      clearTimeout(timer);
      running.delete(id);
    }
  }

  const pending = new Set();
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write(failure(null, -32700, 'Parse error'));
      continue;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      write(failure(null, -32600, 'Send one JSON-RPC message per line; batches are not supported.'));
      continue;
    }
    if (message.method === 'notifications/cancelled') running.get(message.params?.requestId)?.abort('cancelled');
    if (typeof message.method !== 'string' || message.id === undefined || message.id === null) continue;
    const controller = new AbortController();
    running.set(message.id, controller);
    const job = forward(message, controller).finally(() => pending.delete(job));
    pending.add(job);
  }
  await Promise.all(pending);
}
