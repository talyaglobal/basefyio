// Generated beside the function's code at build time; runs before the function's own module (ES import order).
// - console output is tagged with the invocation id (a debugging aid only: user code can forge it);
// - a `Deno.serve(handler)` call is captured instead of opening a port, so both contract shapes work.
import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";

export const bfInvocation = new AsyncLocalStorage<string>();

type Handler = (req: Request, info?: unknown) => Response | Promise<Response>;
let captured: Handler | null = null;
export function bfCapturedHandler(): Handler | null {
  return captured;
}

const write = console.log.bind(console);
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  (console as unknown as Record<string, unknown>)[level] = (...args: unknown[]) => {
    write("\x1e" + JSON.stringify({ i: bfInvocation.getStore() ?? "", l: level, m: format(...args) }));
  };
}

export const bfRealServe = Deno.serve.bind(Deno);
(Deno as unknown as { serve: unknown }).serve = (...args: unknown[]) => {
  for (const a of args) {
    if (typeof a === "function") captured = a as Handler;
    else if (a && typeof a === "object" && typeof (a as { handler?: unknown }).handler === "function") {
      captured = (a as { handler: Handler }).handler;
    }
  }
  const never = new Promise<void>(() => {});
  return { finished: never, shutdown: async () => {}, ref() {}, unref() {}, addr: { transport: "tcp", hostname: "0.0.0.0", port: 0 } };
};
