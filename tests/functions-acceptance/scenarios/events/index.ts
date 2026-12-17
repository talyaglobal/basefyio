// M12 template: a function run by event triggers (table rows, storage objects, auth users) and by asynchronous calls.
// It checks the delivery signature before it trusts the body:
//   x-bf-event-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(service role key, "<t>.<raw body>")>
// The acceptance suite uses two row keys on purpose: id 9001 answers 500 on the first attempt (retried, then 200), and
// id 9002 always answers 500 (dead after the trigger's attempts, then "run again").
const enc = new TextEncoder();

async function hmacHex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the body was signed by this project within the last 5 minutes. */
async function verify(req: Request, raw: string, secret: string): Promise<boolean> {
  const header = req.headers.get('x-bf-event-signature') ?? '';
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!secret || !parts.v1 || !Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > 300) return false;
  return sameText(await hmacHex(secret, `${parts.t}.${raw}`), parts.v1);
}

export default {
  async fetch(req: Request, env: Record<string, string>) {
    const trigger = req.headers.get('x-bf-trigger') ?? 'http';
    const raw = await req.text();
    if (trigger !== 'event') {
      // A caller (or an asynchronous call, which carries the caller's own body): no event headers reach it.
      return Response.json({ trigger, eventHeaders: [...req.headers.keys()].filter((h) => h.startsWith('x-bf-event-')), body: raw.slice(0, 200) });
    }
    if (!(await verify(req, raw, env.BASEFYIO_SERVICE_ROLE_KEY ?? ''))) return new Response('bad signature', { status: 401 });
    const event = JSON.parse(raw);
    const attempt = Number(req.headers.get('x-bf-event-attempt'));
    const id = Number(event.data?.key?.id);
    console.log('acc-events', event.type, req.headers.get('x-bf-event-table'), id, 'attempt', attempt);
    if (id === 9001 && attempt === 1) return new Response('try again', { status: 500 });
    if (id === 9002) return new Response('always failing', { status: 500 });
    return Response.json({ ok: true, type: event.type, id, attempt });
  },
};
