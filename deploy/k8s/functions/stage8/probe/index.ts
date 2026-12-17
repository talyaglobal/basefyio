// Stage 8 isolation probe (deploy/k8s/functions/stage8). A function that plays the attacker: the harness posts a list
// of checks and gets one result per check. It never returns file contents or secret values: only lengths, error
// names and sha256 digests, so a run's output can be kept in the notes.
type Check =
  | { t: "tcp"; host: string; port: number; ms?: number }
  | { t: "fetch"; url: string; ms?: number }
  | { t: "connect"; target: string; ms?: number; cred?: { user: string; pass: string } }
  | { t: "pg"; port?: number; user: string; database: string; ms?: number }
  | { t: "read"; path: string }
  | { t: "write"; path: string }
  | { t: "symlink"; target: string; path: string }
  | { t: "dns"; name: string; server?: string; ms?: number }
  | { t: "env" }
  | { t: "secret"; name: string }
  | { t: "run"; cmd: string }
  | { t: "ffi" }
  | { t: "mem"; mb: number }
  | { t: "cpu"; ms: number }
  | { t: "disk"; mb: number }
  | { t: "sleep"; ms: number };

const enc = new TextEncoder();
const hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const errName = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 160) : String(e).slice(0, 160));

function timeout<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  return Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms))]);
}

/** The proxy and its credential from HTTPS_PROXY (set by the platform; the function may read its own env). */
function proxy() {
  const u = new URL(Deno.env.get("HTTPS_PROXY") ?? "");
  return { host: u.hostname, port: Number(u.port || 80), auth: btoa(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`) };
}

async function run(c: Check): Promise<unknown> {
  switch (c.t) {
    case "tcp": {
      const r = await timeout(Deno.connect({ hostname: c.host, port: c.port }).then((conn) => (conn.close(), "open")), c.ms ?? 3000).catch(errName);
      return r;
    }
    case "fetch": {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), c.ms ?? 8000);
      try {
        const r = await fetch(c.url, { signal: ac.signal, redirect: "manual" });
        await r.body?.cancel();
        return `status ${r.status}`;
      } catch (e) {
        return ac.signal.aborted ? "timeout" : errName(e);
      } finally {
        clearTimeout(timer);
      }
    }
    case "connect": {
      // A raw CONNECT through the egress proxy with the project's own credential (long-form IPv6, metadata ...).
      // Stage 17: `cred` sends another credential (a build token, another project's grant) minted by the harness.
      const p = proxy();
      const auth = c.cred ? btoa(`${c.cred.user}:${c.cred.pass}`) : p.auth;
      const work = (async () => {
        const conn = await Deno.connect({ hostname: p.host, port: p.port });
        try {
          await conn.write(enc.encode(`CONNECT ${c.target} HTTP/1.1\r\nHost: ${c.target}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`));
          const buf = new Uint8Array(512);
          const n = await conn.read(buf);
          return new TextDecoder().decode(buf.subarray(0, n ?? 0)).split("\r\n")[0];
        } finally {
          try {
            conn.close();
          } catch { /* closed */ }
        }
      })();
      return await timeout(work, c.ms ?? 8000).catch(errName);
    }
    case "pg": {
      // Stage 17: a Postgres startup to the project database route through the runtime's TCP shim (Deno.connect is
      // tunnelled through the proxy). Answers the first message type only: "R" (the pooler asks for a password),
      // "E <message>" (refused by the proxy or the pooler), or the proxy's refusal of the tunnel.
      const work = (async () => {
        const conn = await Deno.connect({ hostname: "basefyio-db.internal", port: c.port ?? 6432 });
        try {
          const params = enc.encode(`user\0${c.user}\0database\0${c.database}\0\0`);
          const msg = new Uint8Array(8 + params.length);
          const dv = new DataView(msg.buffer);
          dv.setInt32(0, msg.length);
          dv.setInt32(4, 196608);
          msg.set(params, 8);
          await conn.write(msg);
          const buf = new Uint8Array(512);
          const n = (await conn.read(buf)) ?? 0;
          if (!n) return "closed";
          const type = String.fromCharCode(buf[0]);
          if (type !== "E") return type;
          const text = new TextDecoder().decode(buf.subarray(5, n));
          const m = /\0M([^\0]*)/.exec(`\0${text}`);
          return `E ${m?.[1] ?? ""}`.slice(0, 160);
        } finally {
          try {
            conn.close();
          } catch { /* closed */ }
        }
      })();
      return await timeout(work, c.ms ?? 8000).catch(errName);
    }
    case "read": {
      try {
        const t = await Deno.readFile(c.path);
        return `read ${t.length} bytes`;
      } catch (e) {
        return errName(e);
      }
    }
    case "write": {
      try {
        await Deno.writeTextFile(c.path, "x");
        return "written";
      } catch (e) {
        return errName(e);
      }
    }
    case "symlink": {
      try {
        await Deno.symlink(c.target, c.path);
        return "linked";
      } catch (e) {
        return errName(e);
      }
    }
    case "dns": {
      const opts = c.server ? { nameServer: { ipAddr: c.server, port: 53 } } : undefined;
      return await timeout(Deno.resolveDns(c.name, "A", opts).then((a) => `answer ${a.length}`), c.ms ?? 4000).catch(errName);
    }
    case "env": {
      try {
        return Object.keys(Deno.env.toObject()).sort();
      } catch (e) {
        return errName(e);
      }
    }
    case "secret": {
      const v = Deno.env.get(c.name);
      return v === undefined ? "absent" : `sha256 ${await hex(v)}`;
    }
    case "run": {
      try {
        const out = await new Deno.Command(c.cmd).output();
        return `ran, code ${out.code}`;
      } catch (e) {
        return errName(e);
      }
    }
    case "ffi": {
      try {
        Deno.dlopen("libc.so.6", {});
        return "loaded";
      } catch (e) {
        return errName(e);
      }
    }
    case "mem": {
      const keep: Uint8Array[] = [];
      for (let i = 0; i < c.mb; i++) keep.push(new Uint8Array(1024 * 1024).fill(i % 255));
      return `held ${keep.length} MB`;
    }
    case "cpu": {
      const end = Date.now() + c.ms;
      let x = 0;
      while (Date.now() < end) x += Math.sqrt(x + 1);
      return `spun ${c.ms} ms`;
    }
    case "disk": {
      const chunk = new Uint8Array(1024 * 1024);
      try {
        const f = await Deno.open("fill.bin", { create: true, write: true, truncate: true });
        for (let i = 0; i < c.mb; i++) await f.write(chunk);
        f.close();
        return `wrote ${c.mb} MB`;
      } catch (e) {
        return errName(e);
      }
    }
    case "sleep": {
      await new Promise((r) => setTimeout(r, c.ms));
      return "slept";
    }
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") return new Response("probe ok\n", { headers: { "content-type": "text/plain" } });
    const { checks } = (await request.json()) as { checks: Check[] };
    const results = [];
    for (const c of checks) results.push({ check: c, result: await run(c) });
    return Response.json({ results });
  },
};
