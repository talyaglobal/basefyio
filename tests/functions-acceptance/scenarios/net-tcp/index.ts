// TCP probe (Stage 17): opens a plain TCP connection to ?h=<host>&p=<port> with node:net (the runtime tunnels it
// through the egress proxy) and reports whether it opened. Never sends or returns any data.
import net from 'node:net';

export default {
  fetch(req: Request) {
    const q = new URL(req.url).searchParams;
    const host = q.get('h') ?? '';
    const port = Number(q.get('p') ?? 0);
    return new Promise<Response>((resolve) => {
      const s = net.connect({ host, port });
      const done = (body: Record<string, unknown>) => {
        clearTimeout(timer);
        s.destroy();
        resolve(Response.json(body));
      };
      const timer = setTimeout(() => done({ outcome: 'timeout' }), 8000);
      s.once('connect', () => done({ outcome: 'connected' }));
      s.once('error', (e: Error & { code?: string }) => done({ outcome: 'error', code: e.code ?? null, error: String(e.message).slice(0, 200) }));
    });
  },
};
