// M4 template: APNs. ES256 provider token signed with Web Crypto, sent over `fetch` on 443 to the sandbox host.
// With a throw-away key Apple answers 403 InvalidProviderToken: reachability and the request shape are proven;
// a real send needs the owner's Apple key (not available, stated as unproven in the results note).
const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export default {
  async fetch() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const head = b64u(JSON.stringify({ alg: 'ES256', kid: 'ABC123DEFG' }));
    const claim = b64u(JSON.stringify({ iss: 'ABCDE12345', iat: Math.floor(Date.now() / 1000) }));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(`${head}.${claim}`));
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, new TextEncoder().encode(`${head}.${claim}`));
    let status = 0; let reason: string | null = null; let err: string | null = null;
    try {
      const r = await fetch('https://api.sandbox.push.apple.com/3/device/' + '0'.repeat(64), {
        method: 'POST', headers: { authorization: `bearer ${head}.${claim}.${b64u(sig)}`, 'apns-topic': 'com.example.acc', 'apns-push-type': 'alert' }, body: JSON.stringify({ aps: { alert: 'x' } }),
      });
      status = r.status; reason = (await r.json().catch(() => ({})))?.reason ?? null;
    } catch (e) { err = String(e); }
    return Response.json({ es256Verified: ok, apnsStatus: status, apnsReason: reason, error: err });
  },
};
