// M1 template: payment webhook, `public` mode. The signature is checked on the RAW body with
// HMAC-SHA256 (the scheme payment providers use: `t=<unix>,v1=<hex>` over `t.body`). Secret in ACC_WEBHOOK_SECRET.
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
function safeEqual(a: string, b: string) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

export default {
  async fetch(req: Request, env: Record<string, string>) {
    if (req.method !== 'POST') return new Response('method', { status: 405 });
    const raw = await req.text(); // raw body, never re-serialised
    const sig = req.headers.get('x-signature') ?? '';
    const parts = Object.fromEntries(sig.split(',').map((p) => p.split('=') as [string, string]));
    if (!parts.t || !parts.v1) return Response.json({ error: 'bad_signature_header' }, { status: 400 });
    if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return Response.json({ error: 'stale' }, { status: 400 });
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.ACC_WEBHOOK_SECRET ?? ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${parts.t}.${raw}`)));
    if (!safeEqual(mac, parts.v1)) return Response.json({ error: 'signature_mismatch' }, { status: 400 });
    const event = JSON.parse(raw);
    return Response.json({ received: true, id: event.id, type: event.type });
  },
};
