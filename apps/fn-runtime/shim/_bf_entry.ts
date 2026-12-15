// Bundle entry generated at build time. `__BF_ENTRYPOINT__` is replaced by the function's entrypoint file.
import { bfCapturedHandler, bfInvocation, bfRealServe } from "./_bf_pre.ts";
import * as bfModule from "./__BF_ENTRYPOINT__";

const socket = Deno.env.get("BF_SOCKET") ?? "";
Deno.env.delete("BF_SOCKET");
const env: Record<string, string> = Object.freeze({ ...Deno.env.toObject() }) as Record<string, string>;
const pending = new Set<Promise<unknown>>();
const ctx = Object.freeze({
  waitUntil(p: Promise<unknown>) {
    const t = Promise.resolve(p).catch((err) => console.error("waitUntil:", err)).finally(() => pending.delete(t));
    pending.add(t);
  },
});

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
