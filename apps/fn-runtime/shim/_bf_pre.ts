// Generated beside the function's code at build time; runs before the function's own module (ES import order).
// - console output is tagged with the invocation id (a debugging aid only: user code can forge it);
// - a `Deno.serve(handler)` call is captured instead of opening a port, so both contract shapes work;
// - TCP, TLS and HTTP/2 clients are routed through the egress proxy (_bf_net.ts, Stage 17).
import "./_bf_net.ts";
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

/** A control line for the supervisor (pending `waitUntil` work); never a log line. */
export function bfControl(line: Record<string, unknown>): void {
  write("\x1e" + JSON.stringify(line));
}

// The project's own API (M2). A sandbox has one way out, the egress proxy, and the cluster's public load balancer is
// not reachable through it; so `fetch` calls to the platform's own origin (BASEFYIO_URL, and SUPABASE_URL, which is the
// same) go as plain requests for the proxy's platform route, which sends them to the API inside the cluster. The URL a
// function reads, builds and returns stays the public one. Only `fetch` is routed: other HTTP clients reach the
// platform API by `fetch`-based libraries (basefyio-js and compatible clients use fetch).
const PLATFORM_ALIAS = "basefyio-platform.internal";
const platformOrigin = (() => {
  try {
    const u = new URL(Deno.env.get("BASEFYIO_URL") ?? "");
    return u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
})();
const viaProxy = !!(Deno.env.get("HTTP_PROXY") || Deno.env.get("http_proxy"));
if (platformOrigin && viaProxy) {
  const realFetch = globalThis.fetch.bind(globalThis);
  const routed = (input: RequestInfo | URL): string | null => {
    try {
      const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : String(input));
      return url.origin === platformOrigin ? `http://${PLATFORM_ALIAS}${url.pathname}${url.search}` : null;
    } catch {
      return null;
    }
  };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const to = routed(input);
    if (!to) return realFetch(input, init);
    return realFetch(input instanceof Request ? new Request(to, input) : to, init);
  }) as typeof fetch;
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
