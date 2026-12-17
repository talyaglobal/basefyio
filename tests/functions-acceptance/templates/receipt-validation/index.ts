// In-app purchase check: asks the store itself whether a purchase is real and current, so the app never decides
// on its own. iOS uses the App Store Server API; Android uses the Google Play Developer API (subscriptions).
// Deploy:   basefyio functions deploy receipt-validation --auth user
// Secrets (iOS):     APPSTORE_KEY_P8, APPSTORE_KEY_ID, APPSTORE_ISSUER_ID (an In-App Purchase key from App Store Connect),
//                    APPSTORE_BUNDLE_ID, APPSTORE_ENV ("production" or "sandbox", default sandbox)
// Secrets (Android): PLAY_SERVICE_ACCOUNT (a service-account key file with access to the Play Console, whole JSON)
// Body:     { "platform": "ios", "transactionId": "..." }
//       or  { "platform": "android", "packageName": "...", "purchaseToken": "..." }
const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | string) =>
  btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
const pemToDer = (pem: string) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));

async function jwt(header: object, claims: object, pem: string, alg: 'ES256' | 'RS256'): Promise<string> {
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const algo = alg === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(pem), algo, false, ['sign']);
  const sig = await crypto.subtle.sign(alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', key, enc.encode(input));
  return `${input}.${b64url(sig)}`;
}

async function checkApple(transactionId: string, env: Record<string, string>): Promise<Response> {
  if (!env.APPSTORE_KEY_P8 || !env.APPSTORE_KEY_ID || !env.APPSTORE_ISSUER_ID || !env.APPSTORE_BUNDLE_ID) return Response.json({ error: 'not_configured' }, { status: 500 });
  const now = Math.floor(Date.now() / 1000);
  const token = await jwt(
    { alg: 'ES256', kid: env.APPSTORE_KEY_ID, typ: 'JWT' },
    { iss: env.APPSTORE_ISSUER_ID, iat: now, exp: now + 300, aud: 'appstoreconnect-v1', bid: env.APPSTORE_BUNDLE_ID },
    env.APPSTORE_KEY_P8,
    'ES256',
  );
  const host = env.APPSTORE_ENV === 'production' ? 'api.storekit.itunes.apple.com' : 'api.storekit-sandbox.itunes.apple.com';
  const res = await fetch(`https://${host}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return Response.json({ valid: false, reason: 'unknown_transaction' });
  if (!res.ok) return Response.json({ error: 'store_rejected', status: res.status }, { status: 502 });
  // The signed transaction comes straight from Apple over HTTPS, so its payload can be read as it is.
  const { signedTransactionInfo } = await res.json();
  const t = JSON.parse(unb64url(String(signedTransactionInfo).split('.')[1]));
  const active = !t.revocationDate && (!t.expiresDate || t.expiresDate > Date.now());
  return Response.json({ valid: active, productId: t.productId, expiresAt: t.expiresDate ? new Date(t.expiresDate).toISOString() : null });
}

async function checkGoogle(packageName: string, purchaseToken: string, env: Record<string, string>): Promise<Response> {
  let sa: { client_email: string; private_key: string; token_uri?: string };
  try {
    sa = JSON.parse(env.PLAY_SERVICE_ACCOUNT ?? '');
  } catch {
    return Response.json({ error: 'not_configured' }, { status: 500 });
  }
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const assertion = await jwt(
    { alg: 'RS256', typ: 'JWT' },
    { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: tokenUri, iat: now, exp: now + 3600 },
    sa.private_key,
    'RS256',
  );
  const tok = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const tj = await tok.json().catch(() => ({}));
  if (!tok.ok || !tj.access_token) return Response.json({ error: 'token_exchange_failed', status: tok.status, detail: tj.error ?? null }, { status: 502 });
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
    { headers: { authorization: `Bearer ${tj.access_token}` } },
  );
  if (res.status === 404 || res.status === 410) return Response.json({ valid: false, reason: 'unknown_purchase' });
  if (!res.ok) return Response.json({ error: 'store_rejected', status: res.status }, { status: 502 });
  const s = await res.json();
  const item = s.lineItems?.[0] ?? {};
  const active = s.subscriptionState === 'SUBSCRIPTION_STATE_ACTIVE' || s.subscriptionState === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
  return Response.json({ valid: active, productId: item.productId ?? null, expiresAt: item.expiryTime ?? null });
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    const body = await req.json().catch(() => ({}));
    if (body.platform === 'ios' && typeof body.transactionId === 'string' && /^\d{1,40}$/.test(body.transactionId)) {
      return checkApple(body.transactionId, env);
    }
    if (body.platform === 'android' && typeof body.packageName === 'string' && typeof body.purchaseToken === 'string' && body.purchaseToken) {
      return checkGoogle(body.packageName, body.purchaseToken, env);
    }
    return Response.json({ error: 'bad_request' }, { status: 400 });
  },
};
