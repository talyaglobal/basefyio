// M2 / M9 template: runs with the project's own keys. `GET /service-probe` uses the service role against the project's
// REST root (proves the injected key and URL work); `GET /whoami` (user mode) forwards the caller's own token to the
// project's auth endpoint, which is the first step of an account-deletion function.
export default {
  async fetch(req: Request, env: Record<string, string>) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    const base = env.BASEFYIO_URL.replace(/\/+$/, '');
    if (path === '/service-probe') {
      try {
        const r = await fetch(`${base}/rest/v1/`, { headers: { apikey: env.BASEFYIO_SERVICE_ROLE_KEY, authorization: `Bearer ${env.BASEFYIO_SERVICE_ROLE_KEY}` } });
        return Response.json({ status: r.status, base });
      } catch (e) { return Response.json({ error: String((e as Error).message), base }); }
    }
    if (path === '/whoami') {
      const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      try {
        const r = await fetch(`${base}/rest/v1/auth/me`, { headers: { apikey: env.BASEFYIO_ANON_KEY, authorization: `Bearer ${token}` } });
        const j = await r.json().catch(() => ({}));
        return Response.json({ status: r.status, id: j?.id ?? j?.user?.id ?? null });
      } catch (e) { return Response.json({ error: String((e as Error).message), base }); }
    }
    return new Response('not found', { status: 404 });
  },
};
