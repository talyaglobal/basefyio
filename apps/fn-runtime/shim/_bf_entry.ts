// Bundle entry generated at build time. `__BF_ENTRYPOINT__` is replaced by the function's entrypoint file.
import { bfCapturedHandler, bfControl, bfInvocation, bfRealServe } from "./_bf_pre.ts";
import * as bfModule from "./__BF_ENTRYPOINT__";

const socket = Deno.env.get("BF_SOCKET") ?? "";
Deno.env.delete("BF_SOCKET");
const env: Record<string, string> = Object.freeze({ ...Deno.env.toObject() }) as Record<string, string>;
const pending = new Set<Promise<unknown>>();
// Work after the response (Stage 15): the supervisor is told how much is pending, so it may run for the plan's
// wall-clock limit after the last call; past that budget the process gets the shutdown signal below.
function waitUntil(p: Promise<unknown>): void {
  const t: Promise<unknown> = Promise.resolve(p)
    .catch((err) => console.error("waitUntil:", err))
    .finally(() => {
      pending.delete(t);
      bfControl({ w: pending.size });
    });
  pending.add(t);
  bfControl({ w: pending.size });
}
// The project's API as the caller or as the service role (feedback #579). `asUser(req)` carries the caller's own access
// token (the request's `Authorization: Bearer ...`) with the anon key, so row-level security decides what the call may
// read and write; a request without a token, or with the anon key as its token, runs as anon. The API checks the token,
// so a forged one gets nothing; a caller that sent the service key keeps the service role it already holds.
// `asService()` carries the service key, which BYPASSES row-level security: only for work not done on a caller's behalf.
// Both give what a client library takes (url, apiKey, headers) and a `fetch` that adds those headers and reaches only
// the project's own API, so a caller's token never goes to another host.
type BfApiFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type BfApi = Readonly<{ url: string; projectId: string; apiKey: string; accessToken: string | null; headers: Readonly<Record<string, string>>; fetch: BfApiFetch }>;
function bfApi(apiKey: string, accessToken: string | null): BfApi {
  const url = env.BASEFYIO_URL ?? "";
  const headers = Object.freeze({ apikey: apiKey, Authorization: `Bearer ${accessToken ?? apiKey}` });
  const apiFetch: BfApiFetch = (input, init) => {
    let req: Request;
    try {
      req = new Request(input instanceof Request ? input : new URL(String(input), url), init);
    } catch {
      return Promise.reject(new TypeError(`Cannot call ${String(input instanceof Request ? input.url : input)}: BASEFYIO_URL is not set or the address is invalid.`));
    }
    let origin = "";
    try {
      origin = new URL(url).origin;
    } catch { /* no project address: every call is refused below */ }
    if (!origin || new URL(req.url).origin !== origin) {
      return Promise.reject(new TypeError(`This fetch reaches only the project's API (${origin || "BASEFYIO_URL"}); use the global fetch for ${new URL(req.url).host}.`));
    }
    const h = new Headers(req.headers);
    for (const [k, v] of Object.entries(headers)) h.set(k, v);
    return globalThis.fetch(new Request(req, { headers: h }));
  };
  return Object.freeze({ url, projectId: env.BASEFYIO_PROJECT_ID ?? "", apiKey, accessToken, headers, fetch: apiFetch });
}
function asUser(req: Request): BfApi {
  if (!req || typeof (req as Request).headers?.get !== "function") throw new TypeError("asUser(req) needs the incoming Request.");
  const anon = env.BASEFYIO_ANON_KEY ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get("authorization") ?? "");
  const token = m && m[1] !== anon ? m[1] : null;
  return bfApi(anon, token);
}
function asService(): BfApi {
  return bfApi(env.BASEFYIO_SERVICE_ROLE_KEY ?? "", null);
}
const ctx = Object.freeze({ waitUntil, asUser, asService });
// The global form many function examples use: `EdgeRuntime.waitUntil(promise)`.
Object.defineProperty(globalThis, "EdgeRuntime", { value: Object.freeze({ waitUntil }), writable: false, configurable: false, enumerable: false });
// The same helpers for the `Deno.serve(handler)` and `(req) => Response` forms, which get no ctx: `basefyio.asUser(req)`.
// The function's module has already run (ES import order): a `basefyio` global it set is left as it is.
if (!("basefyio" in globalThis)) {
  Object.defineProperty(globalThis, "basefyio", { value: Object.freeze({ asUser, asService }), writable: true, configurable: true, enumerable: false });
}

// The shutdown signal (Stage 15): an idle, replaced or over-budget process gets SIGTERM and 5 s. Listeners of the
// `beforeunload` event run first (event.detail.reason says why), then pending waitUntil work gets the rest of the grace.
let shuttingDown = false;
try {
  Deno.addSignalListener("SIGTERM", () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      globalThis.dispatchEvent(new CustomEvent("beforeunload", { detail: { reason: "shutdown" } }));
    } catch (err) {
      console.error("beforeunload:", err);
    }
    const left = Promise.allSettled([...pending]);
    void Promise.race([left, new Promise((r) => setTimeout(r, 4_500))]).finally(() => Deno.exit(0));
  });
} catch { /* signals unavailable (not Linux or macOS): the supervisor's kill still applies */ }

type Handler = (req: Request, info?: unknown) => Response | Promise<Response>;
// deno-lint-ignore no-explicit-any
const def: any = (bfModule as any).default;
function resolve(): Handler | null {
  if (def && typeof def.fetch === "function") return (req) => def.fetch(req, env, ctx);
  if (typeof def === "function") return (req, info) => def(req, info);
  return bfCapturedHandler();
}

bfRealServe({ path: socket, onListen() {} }, (req, info) => {
  const id = req.headers.get("x-bf-invocation-id") ?? "";
  return bfInvocation.run(id, async () => {
    const handler = resolve();
    if (!handler) {
      return new Response(
        JSON.stringify({ code: "no_handler", message: "The function exports no handler: use `export default { fetch(req, env, ctx) {} }` or call Deno.serve(handler)." }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    try {
      return await handler(req, info);
    } catch (err) {
      console.error(err);
      return new Response(JSON.stringify({ code: "function_error", message: "The function threw an error; see its logs." }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
  });
});
