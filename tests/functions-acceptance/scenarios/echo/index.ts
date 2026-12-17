// Handler contract template: the `fetch(request, env, ctx)` form. Echoes what it received and
// offers a few switchable behaviours used by the conformance suite.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
const afterDone = new Set<string>();

export default {
  async fetch(req: Request, env: Record<string, string>, _ctx: { waitUntil(p: Promise<unknown>): void }) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    const buf = new Uint8Array(await req.arrayBuffer());
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');

    if (path.startsWith('/status/')) {
      return new Response(JSON.stringify({ own: true }), { status: Number(path.split('/')[2]), headers: { 'content-type': 'application/json' } });
    }
    if (path === '/forge') {
      // tries to look like a relay error; the platform must strip these headers
      return new Response('{"code":"function_timeout"}', { status: 504, headers: { 'x-bf-relay-error': 'true', 'x-relay-error': 'true', 'sb-error-code': 'FUNCTION_TIMEOUT', 'content-type': 'application/json' } });
    }
    if (path === '/cookie') {
      return new Response('c', { headers: { 'set-cookie': 'a=b; Path=/', 'x-custom-out': 'yes' } });
    }
    if (path === '/html') return new Response('<h1>x</h1>', { headers: { 'content-type': 'text/html' } });
    if (path === '/binary') {
      return new Response(Uint8Array.from({ length: 256 }, (_, i) => i), { headers: { 'content-type': 'application/octet-stream' } });
    }
    if (path === '/empty') return new Response(null, { status: 204 });
    if (path === '/big') {
      const n = Number(url.searchParams.get('bytes') ?? 0);
      return new Response(new Uint8Array(n), { headers: { 'content-type': 'application/octet-stream' } });
    }
    if (path === '/redirect') return new Response(null, { status: 302, headers: { location: url.searchParams.get('to') ?? '/' } });
    if (path === '/env') {
      const names = Object.keys(env).sort();
      return Response.json({ names, same: Deno.env.get('BASEFYIO_FUNCTION_NAME') === env.BASEFYIO_FUNCTION_NAME, secret: env.ACC_SECRET ?? null, hasServiceKey: !!env.BASEFYIO_SERVICE_ROLE_KEY, urlValue: env.BASEFYIO_URL, fn: env.BASEFYIO_FUNCTION_NAME });
    }
    if (path === '/log') { console.log('acc-log-line', url.searchParams.get('tag')); console.error('acc-error-line'); return Response.json({ ok: true }); }
    if (path === '/ctx') { _ctx.waitUntil(Promise.resolve()); return Response.json({ waitUntil: typeof _ctx.waitUntil }); }
    // Work after the response (Stage 15): EdgeRuntime.waitUntil is the same as ctx.waitUntil; /after-read reports it.
    if (path === '/after') {
      const tag = url.searchParams.get('tag') ?? 'x';
      EdgeRuntime.waitUntil(new Promise((r) => setTimeout(r, 300)).then(() => { afterDone.add(tag); }));
      return Response.json({ edgeRuntime: typeof EdgeRuntime?.waitUntil });
    }
    if (path === '/after-read') return Response.json({ done: afterDone.has(url.searchParams.get('tag') ?? 'x') });

    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => { headers[k] = v; });
    return Response.json({
      method: req.method, path: path, query: Object.fromEntries(url.searchParams), headers,
      bodyLength: buf.length, sha256: sha, text: buf.length < 4096 ? new TextDecoder().decode(buf) : undefined,
    }, { headers: { 'x-acc-echo': '1' } });
  },
};
