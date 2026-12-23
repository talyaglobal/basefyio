import type { IncomingMessage, Server, ServerResponse } from 'http';

/** How long ordinary requests get to finish before the modules under them are closed. */
export const HTTP_DRAIN_MS = 10_000;

export interface HttpDrain {
  /** Stop keeping connections open, then wait until no request is running, at most `maxMs`. Returns how many still run. */
  drain(maxMs?: number): Promise<number>;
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
    async drain(maxMs = HTTP_DRAIN_MS) {
      draining = true;
      for (const res of running) lastAnswer(res);
      server.closeIdleConnections?.();
      const until = Date.now() + maxMs;
      while (running.size > 0 && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        // A connection whose answer had already begun at the signal turns idle without a `Connection: close`.
        server.closeIdleConnections?.();
      }
      return running.size;
    },
  };
}
