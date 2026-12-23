import type { IncomingMessage, Server, ServerResponse } from 'http';

/** How long ordinary requests get to finish before the modules under them are closed. */
export const HTTP_DRAIN_MS = 10_000;

/**
 * How long a kept-open connection may still bring a request, whose answer then ends it. Closing such a connection
 * outright can cross with a request already on its way, which the caller sees as a lost connection.
 */
export const KEEP_ALIVE_GRACE_MS = 1_500;

export interface HttpDrain {
  /** Stop keeping connections open, then wait until no request is running, at most `maxMs`. Returns how many still run. */
  drain(maxMs?: number, graceMs?: number): Promise<number>;
}

/**
 * Lets the requests of a stopping API finish before Nest closes anything.
 *
 * Nest runs every onModuleDestroy (database client, pools, caches) before it closes the HTTP server. The dashboard
 * and the ingress keep connections open and go on sending requests over them, so during a release such a request
 * reached a process whose database client was already gone and failed. From the signal on, every answer carries
 * `Connection: close`: the caller's next request opens a new connection, which reaches a pod that stays.
 *
 * Call it before the server listens, so every request is counted.
 */
export function httpDrain(server: Server): HttpDrain {
  const running = new Set<ServerResponse>();
  let draining = false;
  const lastAnswer = (res: ServerResponse) => {
    if (!res.headersSent) res.setHeader('Connection', 'close');
  };
  server.prependListener('request', (_req: IncomingMessage, res: ServerResponse) => {
    running.add(res);
    res.once('close', () => running.delete(res));
    if (draining) lastAnswer(res);
  });
  return {
    async drain(maxMs = HTTP_DRAIN_MS, graceMs = KEEP_ALIVE_GRACE_MS) {
      draining = true;
      for (const res of running) lastAnswer(res);
      const from = Date.now();
      const tick = () => new Promise((resolve) => setTimeout(resolve, 50));
      while (Date.now() - from < graceMs) await tick();
      // What is still open carried no request for that long.
      server.closeIdleConnections?.();
      while (running.size > 0 && Date.now() - from < maxMs) {
        await tick();
        server.closeIdleConnections?.();
      }
      return running.size;
    },
  };
}
