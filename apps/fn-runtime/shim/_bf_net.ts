// Generated beside the function's code at build time and imported first by _bf_pre.ts (Stage 17, network reach).
//
// A sandbox has one way out: the egress proxy. `fetch`, WebSocket and the node:http(s) clients use it through the proxy
// variables; raw TCP never would (a database driver, a mail-free TCP protocol, an HTTP/2 client opens its own socket).
// This file routes those sockets through the proxy as `CONNECT host:port` tunnels:
//   - `Deno.connect` and `Deno.connectTls` (TLS is started on the tunnel, end to end with the remote host);
//   - node:net sockets (`net.connect`, `net.createConnection`, `new net.Socket().connect()`): the socket connects to
//     the proxy, sends the CONNECT request before anything of its own, and reports `connect` only once the proxy has
//     opened the tunnel; bytes the driver wrote meanwhile wait;
//   - node:tls `tls.connect` without a socket of its own: a tunnelled socket is made first and TLS runs over it;
//   - node:http2 `http2.connect`: its connection is made through the patched tls/net above.
// tls.connect and http2.connect are patched on the default export; the build points named and namespace imports of
// both modules at it (build.ts routeBuiltinImports).
//
// The proxy is the enforcement (exact host:port grants, public addresses only, caps, logs); this file is only the
// way there. Without a proxy (no HTTPS_PROXY) nothing is patched. A connection the proxy refuses fails with its reason.
import net from "node:net";
import tls from "node:tls";
import http2 from "node:http2";
import { Buffer } from "node:buffer";
import { Duplex } from "node:stream";

interface Proxy {
  host: string;
  port: number;
  auth: string;
}

/** The project's platform database by name (Stage 17): the proxy sends it to the pooler, never anywhere else. */
export const DB_ALIAS = "basefyio-db.internal";

function proxyFromEnv(): Proxy | null {
  const raw = Deno.env.get("HTTPS_PROXY") || Deno.env.get("https_proxy") || Deno.env.get("HTTP_PROXY") || Deno.env.get("http_proxy");
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:") return null;
    const auth = u.username || u.password ? btoa(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`) : "";
    return { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || 80), auth };
  } catch {
    return null;
  }
}

const PROXY = proxyFromEnv();
const MAX_HEADER = 8192;

/** The CONNECT request for host:port (IPv6 literals in brackets). */
function connectRequest(proxy: Proxy, host: string, port: number): string {
  const h = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const auth = proxy.auth ? `Proxy-Authorization: Basic ${proxy.auth}\r\n` : "";
  return `CONNECT ${h}:${port} HTTP/1.1\r\nHost: ${h}:${port}\r\n${auth}\r\n`;
}

/** Status line and body of the proxy's answer; `rest` is anything after the header (data of the tunnel). */
export function parseProxyAnswer(buf: Uint8Array): { status: number; reason: string; rest: Uint8Array } | null {
  const text = new TextDecoder("latin1").decode(buf);
  const end = text.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const head = text.slice(0, end);
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
  const status = m ? Number(m[1]) : 0;
  const len = Number(/\r\ncontent-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
  const body = text.slice(end + 4, end + 4 + Math.min(len, 512));
  return { status, reason: body.trim(), rest: buf.subarray(end + 4) };
}

/** True when a connection to host:port goes through the proxy (everything but the proxy itself). */
function tunnelled(host: string | undefined, port: number): boolean {
  if (!PROXY) return false;
  const h = String(host ?? "localhost").replace(/^\[|\]$/g, "").toLowerCase();
  return !(h === PROXY.host.toLowerCase() && port === PROXY.port);
}

function refused(host: string, port: number, status: number, reason: string): Error {
  const err = new Error(`The egress proxy refused ${host}:${port} (${status || "no answer"}${reason ? `: ${reason}` : ""}).`);
  (err as Error & { code?: string }).code = status === 429 ? "EAGAIN" : "ECONNREFUSED";
  return err;
}

// ── Deno.connect, Deno.connectTls ──────────────────────────────────────────────

if (PROXY) {
  const proxy = PROXY;
  const realConnect = Deno.connect.bind(Deno);
  const realConnectTls = Deno.connectTls.bind(Deno);

  async function tunnel(host: string, port: number): Promise<Deno.TcpConn> {
    const conn = await realConnect({ hostname: proxy.host, port: proxy.port });
    try {
      const req = new TextEncoder().encode(connectRequest(proxy, host, port));
      for (let off = 0; off < req.length;) off += await conn.write(req.subarray(off));
      // One byte at a time until the end of the header: nothing of the tunnel is read ahead.
      const head: number[] = [];
      const one = new Uint8Array(1);
      for (;;) {
        const n = await conn.read(one);
        if (n === null) throw refused(host, port, 0, "the proxy closed the connection");
        head.push(one[0]);
        const l = head.length;
        if (l >= 4 && head[l - 4] === 13 && head[l - 3] === 10 && head[l - 2] === 13 && head[l - 1] === 10) break;
        if (l > MAX_HEADER) throw refused(host, port, 0, "answer too long");
      }
      const answer = parseProxyAnswer(new Uint8Array(head))!;
      if (answer.status !== 200) {
        // The refusal's short text body, for the message.
        const len = Number(/\r\ncontent-length:\s*(\d+)/i.exec(new TextDecoder().decode(new Uint8Array(head)))?.[1] ?? 0);
        const body = new Uint8Array(Math.min(len, 512));
        let got = 0;
        while (got < body.length) {
          const n = await conn.read(body.subarray(got));
          if (n === null) break;
          got += n;
        }
        throw refused(host, port, answer.status, new TextDecoder().decode(body.subarray(0, got)).trim());
      }
      return conn;
    } catch (err) {
      try {
        conn.close();
      } catch { /* closed */ }
      throw err;
    }
  }

  (Deno as unknown as { connect: unknown }).connect = (opts: Deno.ConnectOptions & { transport?: string }) => {
    if (opts && opts.transport && opts.transport !== "tcp") return realConnect(opts as Deno.ConnectOptions);
    const host = opts?.hostname ?? "127.0.0.1";
    const port = Number(opts?.port);
    if (!tunnelled(host, port)) return realConnect(opts);
    return tunnel(host, port);
  };

  (Deno as unknown as { connectTls: unknown }).connectTls = async (opts: Deno.ConnectTlsOptions) => {
    const host = opts?.hostname ?? "127.0.0.1";
    const port = Number(opts?.port ?? 443);
    if (!tunnelled(host, port)) return realConnectTls(opts);
    const conn = await tunnel(host, port);
    try {
      return await Deno.startTls(conn, { hostname: host, caCerts: opts.caCerts, alpnProtocols: opts.alpnProtocols });
    } catch (err) {
      try {
        conn.close();
      } catch { /* closed */ }
      throw err;
    }
  };
}

// ── node:net ───────────────────────────────────────────────────────────────────

type Listener = (...args: unknown[]) => unknown;
interface SocketLike {
  emit(ev: string | symbol, ...args: unknown[]): boolean;
  push(chunk: unknown, enc?: unknown): boolean;
  destroy(err?: Error): void;
  once(ev: string, cb: Listener): void;
  write(data: unknown): boolean;
  _writeGeneric?: (writev: boolean, data: unknown, enc: string, cb: (err?: Error) => void) => void;
  _read?: (n: number) => void;
}

/** The target of a `socket.connect(...)` call, whatever form its arguments take (Node's normalizeArgs). */
export function connectTarget(args: unknown[]): { host?: string; port?: number; path?: string; cb?: Listener; options: Record<string, unknown> } {
  let a = args;
  // net.connect() passes the normalized pair [options, cb] as one argument.
  if (a.length === 1 && Array.isArray(a[0])) a = a[0] as unknown[];
  const cb = typeof a[a.length - 1] === "function" ? (a[a.length - 1] as Listener) : undefined;
  const first = a[0];
  if (first !== null && typeof first === "object") {
    const o = first as Record<string, unknown>;
    if (typeof o.path === "string") return { path: o.path, cb, options: o };
    return { host: typeof o.host === "string" ? o.host : undefined, port: Number(o.port), cb, options: o };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first, cb, options: {} };
  return { port: Number(first), host: typeof a[1] === "string" ? (a[1] as string) : undefined, cb, options: {} };
}

if (PROXY) {
  const proxy = PROXY;
  // deno-lint-ignore no-explicit-any
  const SocketProto = (net.Socket as any).prototype;
  const realSocketConnect = SocketProto.connect;
  // deno-lint-ignore no-explicit-any
  const TLSSocket = (tls as any).TLSSocket;

  SocketProto.connect = function (this: SocketLike, ...args: unknown[]) {
    const t = connectTarget(args);
    const host = t.host ?? "localhost";
    const port = Number(t.port);
    if (t.path !== undefined || !Number.isInteger(port) || !tunnelled(host, port)) return realSocketConnect.apply(this, args);
    if (TLSSocket && this instanceof TLSSocket) {
      // A TLS socket that connects by itself: its TLS layer sits on the raw connection and cannot wait for the tunnel.
      // The build points every import of node:tls at the routed tls.connect (build.ts routeBuiltinImports); what is
      // left is `new tls.TLSSocket().connect()` or node:tls loaded by a computed import(). Refused, never unrouted.
      const err = new Error(`TLS to ${host}:${port} cannot go through the egress proxy from a TLS socket that connects by itself (new tls.TLSSocket().connect(), or node:tls loaded by a computed import()); use tls.connect() or Deno.connectTls().`);
      (err as Error & { code?: string }).code = "ECONNREFUSED";
      queueMicrotask(() => this.destroy(err));
      return this;
    }
    const sock = this;
    const realEmit = sock.emit;
    const realPush = sock.push;
    let phase: "proxy" | "answer" | "open" = "proxy";
    let acc = new Uint8Array(0);
    const restore = () => {
      delete (sock as unknown as Record<string, unknown>).emit;
      delete (sock as unknown as Record<string, unknown>).push;
      if (sock.emit !== realEmit) sock.emit = realEmit;
      if (sock.push !== realPush) sock.push = realPush;
    };
    sock.emit = function (this: SocketLike, ev: string | symbol, ...a: unknown[]) {
      if (phase !== "open" && (ev === "connect" || ev === "ready" || ev === "lookup")) {
        if (ev === "connect" && phase === "proxy") {
          phase = "answer";
          const req = Buffer.from(connectRequest(proxy, host, port), "latin1");
          // Straight to the handle: writes the driver made while connecting are queued behind 'connect' and go after.
          if (typeof sock._writeGeneric === "function") sock._writeGeneric(false, req, "buffer", () => undefined);
          else sock.write(req);
          // Reading starts now: a socket already flowing waits for 'connect' to read, and 'connect' waits for the answer.
          if (typeof sock._read === "function") sock._read(16384);
        }
        return true;
      }
      if (ev === "error" || ev === "close") restore();
      return realEmit.call(this, ev, ...a);
    } as SocketLike["emit"];
    sock.push = function (this: SocketLike, chunk: unknown, enc?: unknown) {
      if (phase !== "answer") return realPush.call(this, chunk, enc);
      if (chunk === null) {
        restore();
        sock.destroy(refused(host, port, 0, "the proxy closed the connection"));
        return false;
      }
      const bytes = typeof chunk === "string" ? Buffer.from(chunk, enc as BufferEncoding) : (chunk as Uint8Array);
      const next = new Uint8Array(acc.length + bytes.length);
      next.set(acc);
      next.set(bytes, acc.length);
      acc = next;
      const answer = parseProxyAnswer(acc);
      if (!answer) {
        if (acc.length > MAX_HEADER) {
          restore();
          sock.destroy(refused(host, port, 0, "answer too long"));
        }
        return true;
      }
      phase = "open";
      restore();
      if (answer.status !== 200) {
        sock.destroy(refused(host, port, answer.status, answer.reason));
        return false;
      }
      realEmit.call(sock, "connect");
      realEmit.call(sock, "ready");
      if (answer.rest.length) return realPush.call(sock, Buffer.from(answer.rest));
      return true;
    } as SocketLike["push"];
    if (t.cb) sock.once("connect", t.cb);
    const opts: Record<string, unknown> = { host: proxy.host, port: proxy.port };
    for (const k of ["keepAlive", "keepAliveInitialDelay", "noDelay", "timeout"]) if (t.options[k] !== undefined) opts[k] = t.options[k];
    return realSocketConnect.call(this, opts);
  };

  // ── node:tls ──
  // A TLS connection without a socket of its own gets a tunnelled one; TLS then runs over it as a stream, so the
  // handshake starts only after the tunnel is open (bytes written while it opens wait in the socket).
  // deno-lint-ignore no-explicit-any
  const t = tls as any;
  const realTlsConnect = t.connect;
  t.connect = function (...args: unknown[]) {
    const { options, cb } = tlsArgs(args);
    const host = (options.host as string | undefined) ?? "localhost";
    const port = Number(options.port ?? 443);
    if (options.socket || options.path || !tunnelled(host, port)) return realTlsConnect.apply(this, args);
    const raw = net.connect({ host, port });
    const servername = options.servername ?? (net.isIP(host) ? undefined : host);
    const sock = realTlsConnect.call(this, { ...options, socket: streamOf(raw), servername, host, port }, cb);
    raw.on("error", (err: Error) => sock.destroy(err));
    sock.on("close", () => raw.destroy());
    return sock;
  };

  // ── node:http2 ──
  // deno-lint-ignore no-explicit-any
  const h2 = http2 as any;
  const realH2Connect = h2.connect;
  h2.connect = function (authority: unknown, options?: unknown, listener?: unknown) {
    if (typeof options === "function") {
      listener = options;
      options = {};
    }
    const o = { ...(options as Record<string, unknown> ?? {}) };
    if (typeof o.createConnection !== "function") {
      o.createConnection = (url: URL, opts: Record<string, unknown>) => {
        const host = (url.hostname || "localhost").replace(/^\[|\]$/g, "");
        const port = Number(url.port || (url.protocol === "http:" ? 80 : 443));
        if (url.protocol === "http:") return net.connect({ host, port });
        return t.connect({ ...opts, host, port, servername: opts.servername ?? (net.isIP(host) ? undefined : host), ALPNProtocols: ["h2"] });
      };
    }
    return realH2Connect.call(this, authority, o, listener);
  };
}

/** tls.connect's argument forms: (options[, cb]), (port[, host][, options][, cb]). */
function tlsArgs(args: unknown[]): { options: Record<string, unknown>; cb?: Listener } {
  const cb = typeof args[args.length - 1] === "function" ? (args[args.length - 1] as Listener) : undefined;
  const rest = cb ? args.slice(0, -1) : args;
  if (rest[0] !== null && typeof rest[0] === "object") return { options: { ...(rest[0] as Record<string, unknown>) }, cb };
  const options: Record<string, unknown> = {};
  let i = 0;
  if (typeof rest[i] === "number" || (typeof rest[i] === "string" && /^\d+$/.test(rest[i] as string))) options.port = Number(rest[i++]);
  if (typeof rest[i] === "string") options.host = rest[i++];
  if (rest[i] && typeof rest[i] === "object") Object.assign(options, rest[i], { port: options.port ?? (rest[i] as Record<string, unknown>).port, host: options.host ?? (rest[i] as Record<string, unknown>).host });
  return { options, cb };
}

/**
 * The tunnelled socket as a plain stream for the TLS layer: TLS on a native socket attaches to its handle and would
 * start before the tunnel is open; on a stream it reads and writes through the socket, after the CONNECT exchange.
 */
// deno-lint-ignore no-explicit-any
function streamOf(raw: any): Duplex {
  const d = new Duplex({
    read() {
      raw.resume();
    },
    write(chunk, enc, cb) {
      raw.write(chunk, enc, cb);
    },
    final(cb) {
      raw.end(cb);
    },
    destroy(err, cb) {
      raw.destroy(err ?? undefined);
      cb(err);
    },
  });
  raw.on("data", (c: Uint8Array) => {
    if (!d.push(c)) raw.pause();
  });
  raw.on("end", () => d.push(null));
  raw.on("error", (e: Error) => d.destroy(e));
  return d;
}
