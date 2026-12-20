/**
 * fn-router: between platform-api and the function runtimes (plan 3.1, Stage 2).
 *
 * Every request from the API is HMAC-signed (fn-wire.ts); the router checks the signature, picks the
 * runtime that serves the project and relays: builds, bundle loads and invocations (streamed both ways,
 * with its own wall-clock bound). Runtimes send log batches to /v1/ingest with their runtime token; the
 * router signs them and forwards them to the API's ingest route.
 *
 * Driver `static` (driver.ts): a fixed list of runtime URLs (compose, self-hosting, CI). A project always
 * maps to the same runtime (hash of its id), so its concurrency cap is enforced in one place. In this mode
 * several projects share a runtime process: a single-trust-domain mode, never the hosted platform's tenant
 * boundary. Driver `kubernetes` (k8s-driver.ts): one gVisor sandbox pod per project, one pod per build.
 *
 * The router holds no platform secret: the HMAC key shared with the API and the runtime token.
 */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { projectRuntimeToken, relayProof, relayProofValid, sha256Hex, signRequest, UNSIGNED_PAYLOAD, verifyRequest } from './fn-wire.ts';
import { type RuntimeDriver, StaticDriver } from './driver.ts';
import { CapacityError } from './k8s-driver.ts';
import { RouterMetrics } from './metrics.ts';

export { runtimeFor } from './driver.ts';

export interface RouterOptions {
  key: string;
  /** Static driver: the runtimes. Ignored when `driver` is given. */
  runtimeUrls?: string[];
  runtimeToken: string;
  driver?: RuntimeDriver;
  /** API ingest URL; empty = log batches are dropped. */
  ingestUrl?: string;
  /** Extra time the router allows past a call's wall clock before it cuts the call. */
  wallClockSlackMs?: number;
  maxControlBodyBytes?: number;
  log?: (line: Record<string, unknown>) => void;
  /** Prometheus series (GET /metrics). A fresh set when not given. */
  metrics?: RouterMetrics;
  /** GET /metrics needs `Authorization: Bearer <token>` (at least 16 characters); unset, the route answers 404. */
  metricsToken?: string;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length']);

/** Upstream response headers named x-bf-* that the router passes on; every other x-bf-* is dropped (HIGH-1). */
const PASS_CONTROL = new Set(['x-bf-cold-start', 'x-bf-invocation-id', 'x-bf-body-length']);
/** Per response: the router key and the request's signature header, to prove the router's relay answers. */
const proofOf = new WeakMap<http.ServerResponse, { key: string; bind: string }>();
/** Per response: the metrics it is counted in, and whether the runtime loaded the function for it. */
const metricsOf = new WeakMap<http.ServerResponse, RouterMetrics>();
const coldOf = new WeakSet<http.ServerResponse>();

function relay(res: http.ServerResponse, status: number, code: string, message: string, capacity = false) {
  metricsOf.get(res)?.relay(status, code, capacity);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({ code, message });
  const p = proofOf.get(res);
  res.writeHead(status, {
    'content-type': 'application/json',
    'x-bf-relay-error': 'true',
    ...(p ? { 'x-bf-relay-proof': relayProof(p.key, status, p.bind) } : {}),
    'content-length': Buffer.byteLength(body),
  });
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
  if (!opts.runtimeToken || opts.runtimeToken.length < 16) throw new Error('FN_RUNTIME_TOKEN (at least 16 characters) is required');
  const driver: RuntimeDriver = opts.driver ?? new StaticDriver(opts.runtimeUrls ?? [], opts.runtimeToken);
  const slack = opts.wallClockSlackMs ?? 2000;
  const maxControl = opts.maxControlBodyBytes ?? 40 * 1024 * 1024;
  const log = opts.log ?? ((line) => process.stdout.write(JSON.stringify(line) + '\n'));
  const metrics = opts.metrics ?? new RouterMetrics();

  async function forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    target: string,
    body: Buffer | http.IncomingMessage | null,
    token: string,
    wallClockMs: number | null,
    project?: string,
    maxResponseBytes?: number,
  ) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase();
      if (HOP.has(lk) || lk === 'x-bf-signature' || lk === 'x-bf-body-sha256' || lk === 'x-bf-runtime-token' || lk === 'x-bf-owner' || lk === 'x-bf-account') continue;
      if (typeof v === 'string') headers[lk] = v;
      else if (Array.isArray(v)) headers[lk] = v.join(', ');
    }
    headers['x-bf-runtime-token'] = token;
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
      if (project) driver.unreachable?.(project);
      return relay(res, 503, 'runtime_unavailable', 'The functions runtime is not reachable.');
    }
    const out: Record<string, string | string[]> = {};
    up.headers.forEach((v, k) => {
      if (HOP.has(k) || k === 'x-relay-error' || k === 'sb-error-code') return;
      if (k.startsWith('x-bf-') && !PASS_CONTROL.has(k)) return;
      if (k === 'set-cookie') out[k] = up.headers.getSetCookie();
      else out[k] = v;
    });
    // A relay answer only if the runtime proves it with its token (function code holds none); passed on with
    // the router's own proof for this request (HIGH-1).
    if (up.headers.get('x-bf-cold-start') === '1') coldOf.add(res);
    if (up.headers.get('x-bf-relay-error') === 'true' && relayProofValid(token, up.status, headers['x-bf-invocation-id'] ?? '', up.headers.get('x-bf-relay-proof'))) {
      out['x-bf-relay-error'] = 'true';
      const p = proofOf.get(res);
      if (p) out['x-bf-relay-proof'] = relayProof(p.key, up.status, p.bind);
    }
    res.writeHead(up.status, out);
    if (!up.body) {
      if (timer) clearTimeout(timer);
      res.end();
      return;
    }
    try {
      let sent = 0;
      for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
        sent += chunk.length;
        // A control answer (build, load) past the cap is cut, never relayed whole (MEDIUM-1).
        if (maxResponseBytes !== undefined && sent > maxResponseBytes) {
          abort.abort();
          res.destroy();
          return;
        }
        if (!res.write(chunk)) await new Promise((r) => res.once('drain', r));
      }
      res.end();
    } catch {
      res.destroy();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Log batches from runtimes. The router's own runtime token (static driver, one trust domain) may name any
   * project; a sandbox's project token speaks for its project only: every event is bound to it (F5).
   */
  async function ingest(req: http.IncomingMessage, res: http.ServerResponse) {
    const claimed = req.headers['x-bf-runtime-project'];
    let bound: string | null = null;
    if (typeof claimed === 'string' && SAFE_ID.test(claimed)) {
      if (!sameToken(req.headers['x-bf-runtime-token'], projectRuntimeToken(opts.runtimeToken, claimed))) return relay(res, 401, 'unauthorized', 'Runtime token required.');
      bound = claimed;
    } else if (driver.kind !== 'static' || !sameToken(req.headers['x-bf-runtime-token'], opts.runtimeToken)) {
      return relay(res, 401, 'unauthorized', 'Runtime token required.');
    }
    let body = await readBody(req, 8 * 1024 * 1024);
    if (!body) return relay(res, 413, 'payload_too_large', 'Batch too large.');
    if (bound) {
      let parsed: { events?: unknown };
      try {
        parsed = JSON.parse(body.toString('utf8'));
      } catch {
        return relay(res, 400, 'bad_request', 'JSON body required.');
      }
      const events = Array.isArray(parsed?.events) ? parsed.events : [];
      body = Buffer.from(JSON.stringify({ ...parsed, events: events.map((e: unknown) => (e && typeof e === 'object' ? { ...(e as object), project: bound } : e)) }));
    }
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
    const sig = req.headers['x-bf-signature'];
    if (typeof sig === 'string') proofOf.set(res, { key: opts.key, bind: sig });
    metricsOf.set(res, metrics);
    try {
      if (path === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, driver: driver.kind }));
        return;
      }
      if (path === '/metrics' && req.method === 'GET') {
        // Like the API's /metrics: closed unless a token is configured. Sandbox pods reach this port (log ingest).
        if (!opts.metricsToken || opts.metricsToken.length < 16) {
          res.writeHead(404).end();
          return;
        }
        if (!sameToken(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''), opts.metricsToken)) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(metrics.render(driver.stats?.() ?? null));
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
        const started = Date.now();
        res.once('close', () => metrics.call(res.statusCode || 499, Date.now() - started, coldOf.has(res)));
        let t;
        try {
          t = await driver.target(m[1], ownerOf(req), accountOf(req));
        } catch (err) {
          log({ ts: new Date().toISOString(), kind: 'driver', decision: 'error', project: m[1], message: (err as Error)?.message });
          if (teamFull(err)) return relay(res, 429, 'team_capacity', "This team's functions use all of its sandboxes; try again shortly.", true);
          return relay(res, 503, 'runtime_unavailable', 'The functions runtime is not reachable.', err instanceof CapacityError);
        }
        try {
          return await forward(req, res, `${t.base}/v1/invoke/${m[1]}/${m[2]}${m[3] ?? ''}${url.search}`, req, t.token, Number.isFinite(wall) && wall > 0 ? wall : 150_000, m[1]);
        } finally {
          driver.touch(m[1]);
        }
      }

      // Control routes carry a signed body.
      const body = await readBody(req, maxControl);
      if (!body) return relay(res, 413, 'payload_too_large', 'Body too large.');
      if (v.bodyHash === UNSIGNED_PAYLOAD || v.bodyHash !== sha256Hex(body)) return relay(res, 401, 'unauthorized', 'The body does not match its signature.');

      if (path === '/v1/build' && req.method === 'POST') {
        const project = String(req.headers['x-bf-project'] ?? '');
        if (!SAFE_ID.test(project)) return relay(res, 400, 'bad_request', 'x-bf-project is required.');
        let t;
        try {
          t = await driver.buildTarget(project, ownerOf(req), accountOf(req));
        } catch (err) {
          log({ ts: new Date().toISOString(), kind: 'driver', decision: 'error', project, message: (err as Error)?.message });
          if (teamFull(err)) return relay(res, 429, 'team_capacity', "This team's builds use all of its build slots; try again shortly.", true);
          return relay(res, 503, 'runtime_unavailable', 'No build runtime is available.', err instanceof CapacityError);
        }
        try {
          return await forward(req, res, `${t.base}/v1/build`, body, t.token, null, undefined, maxControl);
        } finally {
          await t.release().catch(() => {});
        }
      }
      m = /^\/v1\/fn\/([^/]+)\/([^/]+)$/.exec(path);
      if (m && req.method === 'PUT') {
        if (!SAFE_ID.test(m[1]) || !SAFE_ID.test(m[2])) return relay(res, 400, 'bad_request', 'Invalid project or function.');
        let t;
        try {
          t = await driver.target(m[1], ownerOf(req), accountOf(req));
          // The load carries the function's secrets: only to a runtime that proves it serves this project (N9).
          if (driver.verify && !(await driver.verify(m[1], t))) {
            driver.touch(m[1]);
            t = await driver.target(m[1], ownerOf(req), accountOf(req));
            if (!(await driver.verify(m[1], t))) {
              driver.touch(m[1]);
              throw new Error('the runtime does not serve this project');
            }
          }
        } catch (err) {
          log({ ts: new Date().toISOString(), kind: 'driver', decision: 'error', project: m[1], message: (err as Error)?.message });
          if (teamFull(err)) return relay(res, 429, 'team_capacity', "This team's functions use all of its sandboxes; try again shortly.", true);
          return relay(res, 503, 'runtime_unavailable', 'The functions runtime is not reachable.', err instanceof CapacityError);
        }
        try {
          return await forward(req, res, `${t.base}/v1/fn/${m[1]}/${m[2]}`, body, t.token, null, m[1], 64 * 1024);
        } finally {
          driver.touch(m[1]);
        }
      }
      if (path === '/v1/projects' && req.method === 'GET') {
        // The API's orphan sweep: which projects hold pods right now. The static driver has none of its own.
        const projects = driver.projects ? await driver.projects() : [];
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ projects }));
        return;
      }
      m = /^\/v1\/fn\/([^/]+)$/.exec(path);
      if (m && req.method === 'DELETE') {
        if (!SAFE_ID.test(m[1])) return relay(res, 400, 'bad_request', 'Invalid project.');
        const t = await driver.unload(m[1]);
        if (!t) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ unloaded: true }));
          return;
        }
        return await forward(req, res, `${t.base}/v1/fn/${m[1]}`, null, t.token, null, undefined, 64 * 1024);
      }
      return relay(res, 404, 'not_found', 'Not found.');
    } catch (err) {
      log({ ts: new Date().toISOString(), kind: 'error', message: (err as Error)?.message });
      return relay(res, 500, 'router_error', 'The function router failed.');
    }
  });
}

/** A refusal because the caller's own team holds its share (MEDIUM-2): 429 for that team, not 503 for all. */
function teamFull(err: unknown): boolean {
  return err instanceof CapacityError && err.scope === 'team';
}

/** The team owner's account from the signed x-bf-account header (per-account sandbox cap), or undefined. */
function accountOf(req: http.IncomingMessage): string | undefined {
  const v = req.headers['x-bf-account'];
  return typeof v === 'string' && SAFE_ID.test(v) ? v : undefined;
}

/** The project's team from the signed x-bf-owner header (the driver caps sandboxes per team), or undefined. */
function ownerOf(req: http.IncomingMessage): string | undefined {
  const v = req.headers['x-bf-owner'];
  return typeof v === 'string' && SAFE_ID.test(v) ? v : undefined;
}

/** Constant-time comparison of the runtime token. */
function sameToken(got: unknown, want: string): boolean {
  if (typeof got !== 'string' || !want) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
