// M3 template: FCM v1. Builds the service-account JWT (RS256) with Web Crypto only (no node:http2, no firebase-admin),
// verifies it with the public key, then calls the FCM v1 endpoint over fetch. Without a real service account the
// endpoint answers 401/403 with a Google error object, which proves reachability and the request shape.
const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export default {
  async fetch() {
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64u(JSON.stringify({ iss: 'acc@example.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${claim}`));
    const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, sig, new TextEncoder().encode(`${head}.${claim}`));
    const r = await fetch('https://fcm.googleapis.com/v1/projects/acc-test/messages:send', {
      method: 'POST', headers: { authorization: 'Bearer acc-not-a-real-token', 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token: 'acc', notification: { title: 't', body: 'b' } } }),
    });
    const j = await r.json().catch(() => ({}));
    return Response.json({ jwtVerified: verified, jwtLength: `${head}.${claim}.${b64u(sig)}`.length, fcmStatus: r.status, fcmError: j?.error?.status ?? null });
  },
};
