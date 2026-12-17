// M6 template: OAuth callback on the shared host, no cookies, no pages. The `state` is an HMAC the function issued
// (stateless check, since cookies are dropped), the code is exchanged over fetch, then the user is sent to the app link.
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function mac(secret: string, v: string) { const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(v))); }
export default {
  async fetch(req: Request, env: Record<string, string>) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    const secret = env.BASEFYIO_ANON_KEY;
    if (path === '/start') { const n = crypto.randomUUID(); return Response.json({ state: `${n}.${await mac(secret, n)}` }); }
    const state = url.searchParams.get('state') ?? ''; const code = url.searchParams.get('code') ?? '';
    const [n, sig] = state.split('.');
    if (!n || sig !== await mac(secret, n)) return Response.json({ error: 'bad_state' }, { status: 400 });
    // code exchange against a public echo endpoint (stand-in for the provider's token endpoint)
    const ex = await fetch('https://httpbin.org/post', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code }) });
    const exj = await ex.json().catch(() => ({}));
    const target = url.searchParams.get('app') === 'link' ? 'myapp://auth/callback?ok=1' : '/functions/v1/oauth-callback/done';
    return new Response(null, { status: 302, headers: { location: target, 'x-exchanged': String(exj?.form?.code ?? ex.status) } });
  },
};
