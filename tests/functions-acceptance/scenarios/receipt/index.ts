// M10 template: receipt validation. A store-style signed receipt (ES256 JWS) is verified locally against the store's
// public key; the store's HTTP verification endpoint is also reached to prove the egress path.
const un = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export default {
  async fetch(req: Request) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    if (path === '/issue') { // test helper: a store simulator signs a receipt and publishes its key
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const head = b64u(JSON.stringify({ alg: 'ES256' })); const body = b64u(JSON.stringify({ productId: 'pro.monthly', expires: Date.now() + 86400000 }));
      const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(`${head}.${body}`)));
      return Response.json({ receipt: `${head}.${body}.${sig}`, jwk: await crypto.subtle.exportKey('jwk', pair.publicKey) });
    }
    const { receipt, jwk } = await req.json();
    const [h, b, s] = String(receipt).split('.');
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = !!s && await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, un(s), new TextEncoder().encode(`${h}.${b}`));
    let store: number | null = null;
    try { const r = await fetch('https://sandbox.itunes.apple.com/verifyReceipt', { method: 'POST', body: JSON.stringify({ 'receipt-data': 'acc' }) }); store = (await r.json())?.status ?? r.status; } catch { store = null; }
    return Response.json({ valid, product: valid ? JSON.parse(new TextDecoder().decode(un(b))).productId : null, storeStatus: store });
  },
};
