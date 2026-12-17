// Stage 17: the shim routes raw TCP, TLS and HTTP/2 clients through the egress proxy as CONNECT tunnels
// (shim/_bf_net.ts). A small CONNECT proxy here records every tunnel; the clients run in a child process with the
// shim loaded first and their node:tls / node:http2 imports routed, as in a function bundle.
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { routeBuiltinImports } from "./build.ts";
import { deploy, invoke, startSupervisor } from "./test_helpers.ts";

const SHIM = new URL("./shim/_bf_net.ts", import.meta.url).href;
const TOKEN = "tunnel-test-token";

async function haveOpenssl(): Promise<boolean> {
  try {
    return (await new Deno.Command("openssl", { args: ["version"], stdout: "null", stderr: "null" }).output()).success;
  } catch {
    return false;
  }
}

/** A throwaway CA and a localhost certificate it signs, made at run time (no key material in the repository). */
async function makeCerts(): Promise<{ ca: string; cert: string; key: string }> {
  const dir = await Deno.makeTempDir({ prefix: "bf-tunnel-tls-" });
  const run = async (args: string[]) => {
    const out = await new Deno.Command("openssl", { args, cwd: dir, stdout: "null", stderr: "piped" }).output();
    if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  };
  await run(["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=bf test ca", "-keyout", "ca.key", "-out", "ca.pem"]);
  await run(["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=localhost", "-keyout", "leaf.key", "-out", "leaf.csr"]);
  await Deno.writeTextFile(`${dir}/ext.cnf`, "subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n");
  await run(["x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1", "-extfile", "ext.cnf", "-out", "leaf.pem"]);
  const out = { ca: await Deno.readTextFile(`${dir}/ca.pem`), cert: await Deno.readTextFile(`${dir}/leaf.pem`), key: await Deno.readTextFile(`${dir}/leaf.key`) };
  await Deno.remove(dir, { recursive: true });
  return out;
}

/** A CONNECT proxy: checks the credential, refuses targets in `deny` with 403 and a reason, pipes the rest. */
function startProxy(deny: Set<string>) {
  const seen: string[] = [];
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const auth = `Basic ${btoa(`proj:${TOKEN}`)}`;
  (async () => {
    for await (const conn of listener) {
      (async () => {
        const buf = new Uint8Array(4096);
        let head = "";
        while (!head.includes("\r\n\r\n")) {
          const n = await conn.read(buf);
          if (n === null) return conn.close();
          head += new TextDecoder("latin1").decode(buf.subarray(0, n));
        }
        const m = /^CONNECT (\S+) HTTP\/1\.1\r\n/.exec(head);
        const target = m?.[1] ?? "";
        seen.push(target);
        const refuse = async (status: number, reason: string) => {
          await conn.write(new TextEncoder().encode(`HTTP/1.1 ${status} No\r\nContent-Length: ${reason.length}\r\nConnection: close\r\n\r\n${reason}`));
          conn.close();
        };
        if (!head.includes(`\r\nProxy-Authorization: ${auth}\r\n`)) return refuse(407, "no valid egress token");
        if (!m || deny.has(target)) return refuse(403, `${target} is not granted (grant the exact host:port)`);
        const i = target.lastIndexOf(":");
        let up: Deno.Conn;
        try {
          up = await Deno.connect({ hostname: target.slice(0, i).replace(/^\[|\]$/g, ""), port: Number(target.slice(i + 1)) });
        } catch {
          return refuse(502, "upstream connection failed");
        }
        await conn.write(new TextEncoder().encode("HTTP/1.1 200 Connection Established\r\n\r\n"));
        const rest = head.slice(head.indexOf("\r\n\r\n") + 4);
        if (rest) await up.write(new TextEncoder().encode(rest));
        void conn.readable.pipeTo(up.writable).catch(() => {});
        void up.readable.pipeTo(conn.writable).catch(() => {});
      })().catch(() => {});
    }
  })().catch(() => {});
  const port = (listener.addr as Deno.NetAddr).port;
  return { port, url: `http://proj:${TOKEN}@127.0.0.1:${port}`, seen, close: () => listener.close() };
}

function startEcho() {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  (async () => {
    for await (const c of listener) void c.readable.pipeTo(c.writable).catch(() => {});
  })().catch(() => {});
  return { port: (listener.addr as Deno.NetAddr).port, close: () => listener.close() };
}

async function runClient(code: string, env: Record<string, string>): Promise<Record<string, string>> {
  const file = await Deno.makeTempFile({ suffix: ".ts" });
  await Deno.writeTextFile(file, routeBuiltinImports(`import ${JSON.stringify(SHIM)};\n${code}`));
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "--no-config", "--no-lock", "--allow-net", "--allow-env", "--allow-read", file],
    env: { ...env, NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  await Deno.remove(file);
  const text = new TextDecoder().decode(out.stdout).trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`client failed: ${text}\n${new TextDecoder().decode(out.stderr)}`);
  }
}

const STEP = `
const out: Record<string, string> = {};
async function step(name: string, f: () => Promise<unknown>) {
  try {
    out[name] = "ok " + String(await Promise.race([f(), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 5000))]));
  } catch (e) {
    out[name] = "error " + (e as Error).message;
  }
}
`;

Deno.test("S17 shim: node:net, Deno.connect and refusals go through the proxy as CONNECT tunnels", async () => {
  const echo = startEcho();
  const proxy = startProxy(new Set(["127.0.0.1:9"]));
  try {
    const r = await runClient(`
import net from "node:net";
import { connect as netConnect, createConnection } from "node:net";
import * as netNs from "node:net";
${STEP}
const P = ${echo.port};
const echoOnce = (s: any, msg: string) => new Promise((res, rej) => {
  s.on("data", (d: unknown) => { res(String(d)); s.destroy(); });
  s.on("error", rej);
  s.write(msg);
});
await step("named net", () => echoOnce(netConnect(P, "127.0.0.1"), "named"));
await step("named createConnection", () => echoOnce(createConnection({ host: "127.0.0.1", port: P }), "named-cc"));
await step("namespace net", () => echoOnce(netNs.connect(P, "127.0.0.1"), "ns"));
await step("net.connect", () => new Promise((res, rej) => {
  const s = net.connect(P, "127.0.0.1", () => s.write("one"));
  s.on("data", (d) => { res(String(d)); s.destroy(); });
  s.on("error", rej);
}));
// Written before the tunnel is open: held until the CONNECT exchange is done.
await step("early write", () => new Promise((res, rej) => {
  const s = net.createConnection({ host: "127.0.0.1", port: P });
  s.write("early");
  s.on("data", (d) => { res(String(d)); s.destroy(); });
  s.on("error", rej);
}));
// A data listener before connect (the pg driver's order).
await step("listener first", () => new Promise((res, rej) => {
  const s = new net.Socket();
  s.on("data", (d) => { res(String(d)); s.destroy(); });
  s.on("error", rej);
  s.connect(P, "127.0.0.1");
  s.once("connect", () => s.write("pg-style"));
}));
await step("Deno.connect", async () => {
  const c = await Deno.connect({ hostname: "127.0.0.1", port: P });
  await c.write(new TextEncoder().encode("deno"));
  const b = new Uint8Array(16);
  const n = await c.read(b);
  c.close();
  return new TextDecoder().decode(b.subarray(0, n ?? 0));
});
await step("net refused", () => new Promise((res, rej) => {
  const s = net.connect(9, "127.0.0.1", () => res("connected?"));
  s.on("error", (e) => rej(e));
}));
await step("Deno refused", async () => { await Deno.connect({ hostname: "127.0.0.1", port: 9 }); return "connected?"; });
console.log(JSON.stringify(out));
Deno.exit(0);
`, { HTTPS_PROXY: proxy.url, PATH: Deno.env.get("PATH") ?? "" });
    assertEquals(r["named net"], "ok named");
    assertEquals(r["named createConnection"], "ok named-cc");
    assertEquals(r["namespace net"], "ok ns");
    assertEquals(r["net.connect"], "ok one");
    assertEquals(r["early write"], "ok early");
    assertEquals(r["listener first"], "ok pg-style");
    assertEquals(r["Deno.connect"], "ok deno");
    assertMatch(r["net refused"], /^error The egress proxy refused 127\.0\.0\.1:\d+ \(403: .*not granted/);
    assertMatch(r["Deno refused"], /^error The egress proxy refused .*403/);
    assertEquals(proxy.seen.filter((t) => t === `127.0.0.1:${echo.port}`).length, 7, JSON.stringify(proxy.seen));
  } finally {
    proxy.close();
    echo.close();
  }
});

Deno.test("S17 shim: without a proxy nothing is patched", async () => {
  const echo = startEcho();
  try {
    const r = await runClient(`
import net from "node:net";
${STEP}
await step("direct", () => new Promise((res, rej) => { const s = net.connect(${echo.port}, "127.0.0.1", () => s.write("d")); s.on("data", (d) => { res(String(d)); s.destroy(); }); s.on("error", rej); }));
console.log(JSON.stringify(out));
Deno.exit(0);
`, { PATH: Deno.env.get("PATH") ?? "" });
    assertEquals(r.direct, "ok d");
  } finally {
    echo.close();
  }
});

Deno.test({
  name: "S17 shim: TLS end to end over the tunnel (tls.connect in every import form, Deno.connectTls, Deno.startTls) and HTTP/2 (node:http2)",
  ignore: !(await haveOpenssl()),
  async fn() {
    const { ca, cert, key } = await makeCerts();
    const ac = new AbortController();
    const server = Deno.serve({ hostname: "127.0.0.1", port: 0, cert, key, signal: ac.signal, onListen() {} }, (req) => new Response(`hello ${new URL(req.url).pathname} over ${req.headers.get("x-proto") ?? "?"}`));
    const port = server.addr.port;
    const proxy = startProxy(new Set(["127.0.0.1:9"]));
    try {
      const r = await runClient(`
import tls from "node:tls";
import http2 from "node:http2";
import { connect as namedTlsConnect } from "node:tls";
import * as tlsNs from "node:tls";
import { connect as namedH2Connect } from "node:http2";
${STEP}
const CA = ${JSON.stringify(ca)};
const P = ${port};
const get = (path: string) => "GET " + path + " HTTP/1.1\\r\\nHost: localhost\\r\\nx-proto: h1\\r\\nConnection: close\\r\\n\\r\\n";
const body = (s: string) => s.split("\\r\\n\\r\\n").slice(1).join("").replace(/^[0-9a-f]+\\r\\n|\\r\\n0\\r\\n\\r\\n$/g, "").trim();
await step("tls.connect", () => new Promise((res, rej) => {
  const s = tls.connect({ host: "127.0.0.1", servername: "localhost", port: P, ca: CA }, () => s.write(get("/tls")));
  let d = ""; s.on("data", (c) => d += c); s.on("end", () => res(body(d))); s.on("error", rej);
}));
await step("tls.connect bad ca", () => new Promise((res, rej) => {
  const s = tls.connect({ host: "127.0.0.1", servername: "localhost", port: P }, () => res("trusted?"));
  s.on("error", (e) => rej(e));
}));
await step("Deno.connectTls", async () => {
  const c = await Deno.connectTls({ hostname: "localhost", port: P, caCerts: [CA] });
  await c.write(new TextEncoder().encode(get("/deno")));
  let s = ""; const b = new Uint8Array(4096);
  for (;;) { const n = await c.read(b); if (n === null) break; s += new TextDecoder().decode(b.subarray(0, n)); }
  c.close();
  return body(s);
});
await step("Deno.startTls", async () => {
  const raw = await Deno.connect({ hostname: "localhost", port: P });
  const c = await Deno.startTls(raw, { hostname: "localhost", caCerts: [CA] });
  await c.write(new TextEncoder().encode(get("/start")));
  let s = ""; const b = new Uint8Array(4096);
  for (;;) { const n = await c.read(b); if (n === null) break; s += new TextDecoder().decode(b.subarray(0, n)); }
  c.close();
  return body(s);
});
await step("http2", () => new Promise((res, rej) => {
  const session = http2.connect("https://localhost:" + P, { ca: CA });
  session.on("error", rej);
  const req = session.request({ ":path": "/h2", "x-proto": "h2" });
  let d = ""; req.on("data", (c) => d += c); req.on("end", () => { session.close(); res(d); }); req.on("error", rej); req.end();
}));
const tlsGet = (connect: any, path: string, port = P) => new Promise((res, rej) => {
  const s = connect({ host: "127.0.0.1", servername: "localhost", port, ca: CA }, () => s.write(get(path)));
  let d = ""; s.on("data", (c: unknown) => d += c); s.on("end", () => res(body(d))); s.on("error", rej);
});
await step("named tls import", () => tlsGet(namedTlsConnect, "/named"));
await step("namespace tls import", () => tlsGet(tlsNs.connect, "/ns"));
await step("dynamic tls import", async () => tlsGet((await import("node:tls")).connect, "/dyn"));
await step("named tls refused", () => tlsGet(namedTlsConnect, "/no", 9));
await step("named http2 import", () => new Promise((res, rej) => {
  const session = namedH2Connect("https://localhost:" + P, { ca: CA });
  session.on("error", rej);
  const req = session.request({ ":path": "/h2named", "x-proto": "h2" });
  let d = ""; req.on("data", (c) => d += c); req.on("end", () => { session.close(); res(d); }); req.on("error", rej); req.end();
}));
// A computed import is not routed: the socket is refused with a message, never opened past the proxy.
await step("computed tls import", async () => tlsGet((await import(["node", "tls"].join(":"))).connect, "/computed"));
console.log(JSON.stringify(out));
Deno.exit(0);
`, { HTTPS_PROXY: proxy.url, PATH: Deno.env.get("PATH") ?? "" });
      assertEquals(r["tls.connect"], "ok hello /tls over h1");
      assertMatch(r["tls.connect bad ca"], /^error /);
      assertEquals(r["Deno.connectTls"], "ok hello /deno over h1");
      assertEquals(r["Deno.startTls"], "ok hello /start over h1");
      assertEquals(r["http2"], "ok hello /h2 over h2");
      assertEquals(r["named tls import"], "ok hello /named over h1");
      assertEquals(r["namespace tls import"], "ok hello /ns over h1");
      assertEquals(r["dynamic tls import"], "ok hello /dyn over h1");
      assertMatch(r["named tls refused"], /^error The egress proxy refused 127\.0\.0\.1:9 \(403: .*not granted/);
      assertEquals(r["named http2 import"], "ok hello /h2named over h2");
      assertMatch(r["computed tls import"], /^error TLS to 127\.0\.0\.1:\d+ cannot go through the egress proxy from a TLS socket that connects by itself/);
      assert(proxy.seen.every((t) => t === `127.0.0.1:${port}` || t === `localhost:${port}` || t === "127.0.0.1:9"), JSON.stringify(proxy.seen));
      assertEquals(proxy.seen.filter((t) => t === `127.0.0.1:${port}`).length, 5, JSON.stringify(proxy.seen));
    } finally {
      proxy.close();
      ac.abort();
      await server.finished;
    }
  },
});

Deno.test("S17 shim: a deployed function reaches a TCP service through the proxy; the database URL's password is never logged", async () => {
  const echo = startEcho();
  const proxy = startProxy(new Set());
  const s = await startSupervisor();
  try {
    const secret = `pw${crypto.randomUUID().replaceAll("-", "")}`;
    const v = await deploy(s, "p17", "tcp", `
import net from "node:net";
export default {
  fetch: (req: Request) => new Promise<Response>((resolve) => {
    const url = new URL(Deno.env.get("BASEFYIO_DB_URL")!);
    console.log("connecting with " + decodeURIComponent(url.password));
    const sock = net.connect(${echo.port}, "127.0.0.1", () => sock.write("via-proxy"));
    sock.on("data", (d) => { sock.destroy(); resolve(new Response(String(d))); });
    sock.on("error", (e) => resolve(new Response(e.message, { status: 502 })));
  }),
};
`, { env: { HTTPS_PROXY: proxy.url, HTTP_PROXY: proxy.url, BASEFYIO_DB_URL: `postgresql://kb_fn_abc:${secret}@basefyio-db.internal:6432/db1?sslmode=disable` } });
    const r = await invoke(s, "p17", "tcp", v, { id: "inv-tcp-1" });
    assertEquals(await r.text(), "via-proxy");
    assert(proxy.seen.includes(`127.0.0.1:${echo.port}`), JSON.stringify(proxy.seen));
    await new Promise((res) => setTimeout(res, 1000));
    const sink = await (await s.call("/v1/debug/sink")).text();
    assert(sink.includes("connecting with"), "the log line arrived");
    assert(!sink.includes(secret), "the database password is redacted");
    assert(sink.includes("connecting with [redacted]"), sink);
  } finally {
    await s.stop();
    proxy.close();
    echo.close();
  }
});

Deno.test({
  name: "S17 build: a deployed function's TLS reaches only the granted host:port in every import form (named, namespace, bare, CommonJS)",
  ignore: !(await haveOpenssl()),
  async fn() {
    const { ca, cert, key } = await makeCerts();
    const ac = new AbortController();
    const server = Deno.serve({ hostname: "127.0.0.1", port: 0, cert, key, signal: ac.signal, onListen() {} }, (req) => new Response(`hello ${new URL(req.url).pathname}`));
    const port = server.addr.port;
    const proxy = startProxy(new Set(["127.0.0.1:9"]));
    const s = await startSupervisor();
    try {
      const v = await deploy(s, "p17", "tls", {
        // A package-style ES module with a bare specifier, and a CommonJS one that destructures require().
        "esm.mjs": `import { connect } from "tls";\nexport const esmConnect = connect;\n`,
        "cjs.cjs": `const { connect } = require("node:tls");\nmodule.exports = { cjsConnect: connect };\n`,
        "index.ts": `
import { connect } from "node:tls";
import * as tlsNs from "node:tls";
import { esmConnect } from "./esm.mjs";
import cjs from "./cjs.cjs";
const CA = ${JSON.stringify(ca)};
const forms: Record<string, any> = { named: connect, namespace: tlsNs.connect, esm: esmConnect, cjs: cjs.cjsConnect };
export default {
  fetch: (req: Request) => new Promise<Response>((resolve) => {
    const u = new URL(req.url);
    const form = u.searchParams.get("form")!;
    const port = Number(u.searchParams.get("port"));
    const sock = forms[form]({ host: "127.0.0.1", servername: "localhost", port, ca: CA }, () => sock.write("GET /" + form + " HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n"));
    let d = "";
    sock.on("data", (c: unknown) => d += c);
    sock.on("end", () => resolve(new Response(d.split("\\r\\n\\r\\n").slice(1).join("").trim())));
    sock.on("error", (e: Error) => resolve(new Response(e.message, { status: 502 })));
  }),
};
`,
      }, { env: { HTTPS_PROXY: proxy.url, HTTP_PROXY: proxy.url } });
      for (const form of ["named", "namespace", "esm", "cjs"]) {
        const ok = await invoke(s, "p17", "tls", v, { sub: `?form=${form}&port=${port}` });
        assertEquals([ok.status, await ok.text()], [200, `hello /${form}`], form);
        const no = await invoke(s, "p17", "tls", v, { sub: `?form=${form}&port=9` });
        assertEquals(no.status, 502, form);
        assertMatch(await no.text(), /^The egress proxy refused 127\.0\.0\.1:9 \(403: .*not granted/, form);
      }
      // Every socket went through the proxy: 4 tunnels to the granted port, 4 refusals, nothing else.
      assertEquals(proxy.seen.filter((t) => t === `127.0.0.1:${port}`).length, 4, JSON.stringify(proxy.seen));
      assertEquals(proxy.seen.filter((t) => t === "127.0.0.1:9").length, 4, JSON.stringify(proxy.seen));
      assertEquals(proxy.seen.length, 8, JSON.stringify(proxy.seen));
    } finally {
      await s.stop();
      proxy.close();
      ac.abort();
      await server.finished;
    }
  },
});
