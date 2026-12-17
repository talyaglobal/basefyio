// Push notification to an iPhone or iPad through the Apple Push Notification service (token-based authentication).
// Deploy:   basefyio functions deploy push-apns            (callers send a project key; use --auth user for signed-in users)
// Secrets:  APNS_KEY_P8    the contents of the .p8 key file from your Apple developer account
//           APNS_KEY_ID    the key's 10-character id          APNS_TEAM_ID  your 10-character team id
//           APNS_TOPIC     your app's bundle id               APNS_ENV      "production" or "sandbox" (default sandbox)
// Body:     { "token": "<device token, hex>", "title": "...", "body": "...", "data": { "k": "v" } }
// The provider token is an ES256 JWT signed with Web Crypto and sent over fetch on port 443.
const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | string) =>
  btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pemToDer = (pem: string) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));

let cached: { jwt: string; until: number } | null = null; // Apple wants a token reused for up to an hour

async function providerToken(env: Record<string, string>): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.jwt;
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID }));
  const claims = b64url(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) }));
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(env.APNS_KEY_P8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // Web Crypto returns the raw r||s signature, which is the form a JWS expects.
  const sig = b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  cached = { jwt: `${head}.${claims}.${sig}`, until: Date.now() + 50 * 60_000 };
  return cached.jwt;
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_TOPIC) return Response.json({ error: 'not_configured' }, { status: 500 });
    const { token, title, body, data } = await req.json().catch(() => ({}));
    if (typeof token !== 'string' || !/^[0-9a-fA-F]{16,200}$/.test(token)) return Response.json({ error: 'token_required' }, { status: 400 });

    const host = env.APNS_ENV === 'production' ? 'api.push.apple.com' : 'api.sandbox.push.apple.com';
    let res: Response;
    try {
      res = await fetch(`https://${host}/3/device/${token}`, {
        method: 'POST',
        headers: {
          authorization: `bearer ${await providerToken(env)}`,
          'apns-topic': env.APNS_TOPIC,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ aps: { alert: { title, body }, sound: 'default' }, ...(data ?? {}) }),
      });
    } catch (err) {
      return Response.json({ error: 'apns_unreachable', detail: String(err) }, { status: 502 });
    }
    if (res.ok) return Response.json({ sent: true, id: res.headers.get('apns-id') });
    const reason = (await res.json().catch(() => ({})))?.reason ?? null;
    if (reason === 'ExpiredProviderToken') cached = null;
    return Response.json({ error: 'apns_rejected', status: res.status, reason }, { status: 502 });
  },
};
