// Streaming template: Server-Sent Events, one event per `gap` ms, and a "model-like" token stream
// that starts after an upstream delay and sends a 5-byte first chunk (the Apple-client case).
export default {
  fetch(req: Request) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    const n = Number(url.searchParams.get('n') ?? 8);
    const gap = Number(url.searchParams.get('gap') ?? 1000);
    const enc = new TextEncoder();
    if (path === '/tokens') {
      const body = new ReadableStream({
        async start(c) {
          c.enqueue(enc.encode('hello')); // 5 bytes, must reach the client before the next chunk
          for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, gap)); c.enqueue(enc.encode(` t${i}`)); }
          c.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    const body = new ReadableStream({
      async start(c) {
        for (let i = 0; i < n; i++) { c.enqueue(enc.encode(`data: ${JSON.stringify({ i, t: Date.now() })}\n\n`)); await new Promise((r) => setTimeout(r, gap)); }
        c.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
  },
};
