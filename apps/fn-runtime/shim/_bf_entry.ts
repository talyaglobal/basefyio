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
const ctx = Object.freeze({ waitUntil });
// The global form many function examples use: `EdgeRuntime.waitUntil(promise)`.
Object.defineProperty(globalThis, "EdgeRuntime", { value: Object.freeze({ waitUntil }), writable: false, configurable: false, enumerable: false });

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
