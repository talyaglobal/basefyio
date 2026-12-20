// A fetch the egress proxy refuses names the host and points to Network access (feedback #596).
// A small CONNECT proxy refuses every target with the reason the real proxy gives; the child process loads the
// bundle prelude (shim/_bf_pre.ts) first, as a function bundle does, and calls fetch.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

const PRE = new URL("./shim/_bf_pre.ts", import.meta.url).href;

function startRefusingProxy() {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  let tunnels = 0;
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
        tunnels++;
        const target = /^CONNECT (\S+) /.exec(head)?.[1] ?? "?";
        const host = target.slice(0, target.lastIndexOf(":"));
        const reason = `${host} is not on this project's egress allow-list (add it under Functions > Network access)`;
        await conn.write(new TextEncoder().encode(`HTTP/1.1 403 Forbidden\r\nContent-Length: ${reason.length}\r\nConnection: close\r\n\r\n${reason}`));
        conn.close();
      })().catch(() => {});
    }
  })();
  return { port: (listener.addr as Deno.NetAddr).port, tunnels: () => tunnels, stop: () => listener.close() };
}

async function runChild(port: number, code: string): Promise<{ out: string; err: string }> {
  const dir = await Deno.makeTempDir({ prefix: "bf-fetch-refusal-" });
  const file = `${dir}/child.ts`;
  await Deno.writeTextFile(file, `import ${JSON.stringify(PRE)};\n${code}`);
  const proxy = `http://proj:tok@127.0.0.1:${port}`;
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-lock", file],
    env: { HTTPS_PROXY: proxy, HTTP_PROXY: proxy },
    clearEnv: false,
    stdout: "piped",
    stderr: "piped",
  }).output();
  await Deno.remove(dir, { recursive: true });
  return { out: new TextDecoder().decode(r.stdout), err: new TextDecoder().decode(r.stderr) };
}

const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test({ name: "a refused fetch names the rejected host and Network access, and the log line says the same", ...opts, fn: async () => {
  const proxy = startRefusingProxy();
  try {
    const { out, err } = await runChild(proxy.port, `
      try { await fetch("https://example.org/x"); } catch (e) { console.log("ERR=" + (e as Error).message + "|" + (e as Error).name + "|" + ((e as Error).cause !== undefined)); }
    `);
    const lines = out.split("\n").filter(Boolean).map((l) => (l.startsWith("\x1e") ? JSON.parse(l.slice(1)) : { m: l }));
    const result = lines.find((l) => String(l.m).startsWith("ERR="));
    assert(result, `stdout: ${out} stderr: ${err}`);
    assertStringIncludes(result.m, "example.org");
    assertStringIncludes(result.m, "Functions > Network access");
    assertStringIncludes(result.m, "|TypeError|true");
    const log = lines.find((l) => l.l === "error");
    assert(log, `no error log line in: ${out}`);
    assertStringIncludes(log.m, "fetch to example.org failed");
    assertStringIncludes(log.m, "Network access");
  } finally {
    proxy.stop();
  }
} });

Deno.test({ name: "the same host fails twice, the log line is written once", ...opts, fn: async () => {
  const proxy = startRefusingProxy();
  try {
    const { out } = await runChild(proxy.port, `
      for (let i = 0; i < 2; i++) { try { await fetch("https://example.org/"); } catch { /* refused */ } }
    `);
    const logs = out.split("\n").filter((l) => l.startsWith("\x1e")).map((l) => JSON.parse(l.slice(1))).filter((l) => l.l === "error");
    assertEquals(logs.length, 1);
  } finally {
    proxy.stop();
  }
} });

Deno.test({ name: "an error that is not a proxy refusal passes through untouched", ...opts, fn: async () => {
  const proxy = startRefusingProxy();
  try {
    const { out } = await runChild(proxy.port, `
      try { await fetch("not a url"); } catch (e) { console.log("ERR=" + (e as Error).message); }
    `);
    const line = out.split("\n").filter((l) => l.startsWith("\x1e")).map((l) => JSON.parse(l.slice(1))).find((l) => String(l.m).startsWith("ERR="));
    assert(line);
    assert(!String(line.m).includes("Network access"));
    assertEquals(proxy.tunnels(), 0);
  } finally {
    proxy.stop();
  }
} });
