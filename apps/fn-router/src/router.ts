/**
 * fn-router: between platform-api and the function runtimes (plan 3.1, Stage 2).
 *
 * Every request from the API is HMAC-signed (fn-wire.ts); the router checks the signature, picks the
 * runtime that serves the project and relays: builds, bundle loads and invocations (streamed both ways,
 * with its own wall-clock bound). Runtimes send log batches to /v1/ingest with their runtime token; the
 * router signs them and forwards them to the API's ingest route.
 *
 * Driver `static` (this file): a fixed list of runtime URLs (compose, self-hosting, CI). A project always
 * maps to the same runtime (hash of its id), so its concurrency cap is enforced in one place. In this mode
 * several projects share a runtime process: a single-trust-domain mode, never the hosted platform's tenant
 * boundary. The Kubernetes driver (one sandbox pod per project) is Stage 7.
 *
 * The router holds no platform secret: the HMAC key shared with the API and the runtime token.
 */
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { sha256Hex, signRequest, UNSIGNED_PAYLOAD, verifyRequest } from './fn-wire.ts';

export interface RouterOptions {
  key: string;
  runtimeUrls: string[];
  runtimeToken: string;
  /** API ingest URL; empty = log batches are dropped. */
  ingestUrl?: string;
  /** Extra time the router allows past a call's wall clock before it cuts the call. */
  wallClockSlackMs?: number;
  maxControlBodyBytes?: number;
  log?: (line: Record<string, unknown>) => void;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length']);

export function runtimeFor(project: string, urls: string[]): string {
  const h = createHash('sha256').update(project).digest();
  return urls[h.readUInt32BE(0) % urls.length];
}

function relay(res: http.ServerResponse, status: number, code: string, message: string) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({ code, message });
  res.writeHead(status, { 'content-type': 'application/json', 'x-bf-relay-error': 'true', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req: http.IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

export function createRouter(opts: RouterOptions): http.Server {
  if (!opts.key || opts.key.length < 16) throw new Error('FN_ROUTER_KEY (at least 16 characters) is required');
  if (!opts.runtimeUrls.length) throw new Error('FN_RUNTIME_URLS is required');
  const slack = opts.wallClockSlackMs ?? 2000;
  const maxControl = opts.maxControlBodyBytes ?? 40 * 1024 * 1024;
  const log = opts.log ?? ((line) => process.stdout.write(JSON.stringify(line) + '\n'));

  async function forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    target: string,
    body: Buffer | http.IncomingMessage | null,
    extraHeaders: Record<string, string>,
    wallClockMs: number | null,
  ) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase();
      if (HOP.has(lk) || lk === 'x-bf-signature' || lk === 'x-bf-body-sha256' || lk === 'x-bf-runtime-token') continue;
      if (typeof v === 'string') headers[lk] = v;
      else if (Array.isArray(v)) headers[lk] = v.join(', ');
    }
    Object.assign(headers, extraHeaders, { 'x-bf-runtime-token': opts.runtimeToken });
    const abort = new AbortController();
    let timedOut = false;
    const timer = wallClockMs ? setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, wallClockMs + slack) : null;
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    let up: Response;
    try {
      const hasBody = body !== null && req.method !== 'GET' && req.method !== 'HEAD';
      up = await fetch(target, {
        method: req.method,
        headers,
        body: hasBody ? (Buffer.isBuffer(body) ? body : (Readable.toWeb(body as Readable) as ReadableStream)) : undefined,
        // @ts-expect-error Node's fetch needs this for a streamed request body
        duplex: 'half',
        redirect: 'manual',
        signal: abort.signal,
      });
    } catch {
      if (timer) clearTimeout(timer);
      if (timedOut) return relay(res, 504, 'function_timeout', 'The function did not answer in time.');
      return relay(res, 503, 'runtime_unavailable', 'The functions runtime is not reachable.');
    }
    const out: Record<string, string | string[]> = {};
    up.headers.forEach((v, k) => {
      if (HOP.has(k)) return;
      if (k === 'set-cookie') out[k] = up.headers.getSetCookie();
      else out[k] = v;
    });
    res.writeHead(up.status, out);
    if (!up.body) {
      if (timer) clearTimeout(timer);
      res.end();
      return;
    }
    try {
      for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
        if (!res.write(chunk)) await new Promise((r) => res.once('drain', r));
      }
      res.end();
    } catch {
      res.destroy();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function ingest(req: http.IncomingMessage, res: http.ServerResponse) {
    if (!sameToken(req.headers['x-bf-runtime-token'], opts.runtimeToken)) return relay(res, 401, 'unauthorized', 'Runtime token required.');
    const body = await readBody(req, 8 * 1024 * 1024);
    if (!body) return relay(res, 413, 'payload_too_large', 'Batch too large.');
    if (!opts.ingestUrl) {
      res.writeHead(202).end();
      return;
    }
    const url = new URL(opts.ingestUrl);
    const signed = signRequest(opts.key, 'POST', `${url.pathname}${url.search}`, sha256Hex(body));
    try {
      const r = await fetch(opts.ingestUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...signed }, body, signal: AbortSignal.timeout(10_000) });
      await r.body?.cancel();
      res.writeHead(r.ok ? 202 : 502).end();
    } catch {
      res.writeHead(502).end();
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://router');
    const path = url.pathname;
    try {
      if (path === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, runtimes: opts.runtimeUrls.length }));
        return;
      }
      if (path === '/v1/ingest' && req.method === 'POST') return await ingest(req, res);

      const v = verifyRequest(opts.key, req.method ?? 'GET', `${path}${url.search}`, req.headers);
      if (!v.ok) {
        log({ ts: new Date().toISOString(), kind: 'signature', decision: 'deny', reason: v.reason, path });
        return relay(res, 401, 'unauthorized', 'Invalid or missing request signature.');
      }

      let m = /^\/v1\/invoke\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
      if (m) {
        if (!SAFE_ID.test(m[1]) || !SAFE_ID.test(m[2])) return relay(res, 400, 'bad_request', 'Invalid project or function.');
        const wall = Number(req.headers['x-bf-wall-clock-ms']);
        const base = runtimeFor(m[1], opts.runtimeUrls);
        return await forward(req, res, `${base}/v1/invoke/${m[1]}/${m[2]}${m[3] ?? ''}${url.search}`, req, {}, Number.isFinite(wall) && wall > 0 ? wall : 150_000);
      }

      // Control routes carry a signed body.
      const body = await readBody(req, maxControl);
      if (!body) return relay(res, 413, 'payload_too_large', 'Body too large.');
      if (v.bodyHash === UNSIGNED_PAYLOAD || v.bodyHash !== sha256Hex(body)) return relay(res, 401, 'unauthorized', 'The body does not match its signature.');

      if (path === '/v1/build' && req.method === 'POST') {
        const project = String(req.headers['x-bf-project'] ?? '');
        if (!SAFE_ID.test(project)) return relay(res, 400, 'bad_request', 'x-bf-project is required.');
        return await forward(req, res, `${runtimeFor(project, opts.runtimeUrls)}/v1/build`, body, {}, null);
      }
      m = /^\/v1\/fn\/([^/]+)\/([^/]+)$/.exec(path);
      if (m && req.method === 'PUT') {
        if (!SAFE_ID.test(m[1]) || !SAFE_ID.test(m[2])) return relay(res, 400, 'bad_request', 'Invalid project or function.');
        return await forward(req, res, `${runtimeFor(m[1], opts.runtimeUrls)}/v1/fn/${m[1]}/${m[2]}`, body, {}, null);
      }
      m = /^\/v1\/fn\/([^/]+)$/.exec(path);
      if (m && req.method === 'DELETE') {
        if (!SAFE_ID.test(m[1])) return relay(res, 400, 'bad_request', 'Invalid project.');
        return await forward(req, res, `${runtimeFor(m[1], opts.runtimeUrls)}/v1/fn/${m[1]}`, null, {}, null);
      }
      return relay(res, 404, 'not_found', 'Not found.');
    } catch (err) {
      log({ ts: new Date().toISOString(), kind: 'error', message: (err as Error)?.message });
      return relay(res, 500, 'router_error', 'The function router failed.');
    }
  });
}

/** Constant-time comparison of the runtime token. */
function sameToken(got: unknown, want: string): boolean {
  if (typeof got !== 'string' || !want) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
