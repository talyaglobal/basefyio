// Push notification through Firebase Cloud Messaging (HTTP v1 API), to Android, iOS and web devices.
// Deploy:   basefyio functions deploy push-fcm            (callers send a project key; use --auth user for signed-in users)
// Secrets:  FCM_SERVICE_ACCOUNT   the service-account key file of your Firebase project (the whole JSON as one value)
// Body:     { "token": "<device registration token>", "title": "...", "body": "...", "data": { "k": "v" } }
// Uses fetch and Web Crypto only: the OAuth token is an RS256-signed JWT exchanged at the token endpoint.
const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | string) =>
  btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pemToDer = (pem: string) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));

interface ServiceAccount { client_email: string; private_key: string; project_id: string; token_uri?: string }
let cached: { token: string; until: number } | null = null; // reused while the function stays warm

async function accessToken(sa: ServiceAccount): Promise<{ token: string } | { error: string; status: number; detail?: string }> {
  if (cached && cached.until > Date.now()) return { token: cached.token };
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: tokenUri, iat: now, exp: now + 3600 }));
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${claims}`)));
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) return { error: 'token_exchange_failed', status: res.status, detail: json.error };
  cached = { token: json.access_token, until: Date.now() + (Number(json.expires_in) || 3600) * 1000 - 60_000 };
  return { token: json.access_token };
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    let sa: ServiceAccount;
    try {
      sa = JSON.parse(env.FCM_SERVICE_ACCOUNT ?? '');
    } catch {
      return Response.json({ error: 'not_configured' }, { status: 500 });
    }
    const { token, title, body, data } = await req.json().catch(() => ({}));
    if (typeof token !== 'string' || !token) return Response.json({ error: 'token_required' }, { status: 400 });

    const auth = await accessToken(sa);
    if ('error' in auth) return Response.json(auth, { status: 502 });
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body }, data } }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return Response.json({ error: 'fcm_rejected', status: res.status, detail: json?.error?.status }, { status: 502 });
    return Response.json({ sent: true, name: json.name });
  },
};
