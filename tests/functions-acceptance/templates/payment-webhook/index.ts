// Payment webhook: checks the provider's signature on the raw request body, then handles the event.
// Deploy:   basefyio functions deploy payment-webhook --auth public
// Secrets:  WEBHOOK_SIGNING_SECRET    the signing secret your payment provider shows for this endpoint
//           WEBHOOK_SIGNATURE_HEADER  optional, the header that carries the signature (default x-signature)
// The signature header looks like  t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">  and may carry several
// v1 values while the provider rotates its secret.
const TOLERANCE_SECONDS = 300;
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Null when the signature is good, else a short reason. */
async function checkSignature(secret: string, header: string | null, raw: string): Promise<string | null> {
  if (!header) return 'missing_signature';
  let t = '';
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 't') t = v ?? '';
    if (k === 'v1' && v) candidates.push(v);
  }
  if (!t || candidates.length === 0) return 'bad_signature_header';
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) return 'stale';
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${raw}`)));
  return candidates.some((c) => sameText(c, expected)) ? null : 'signature_mismatch';
}

/** Your logic. Make it safe to run twice for one event id: providers retry until they get a 2xx. */
async function handleEvent(event: { id: string; type: string; data?: unknown }): Promise<void> {
  switch (event.type) {
    case 'payment.succeeded':
      console.log(`payment ${event.id} succeeded`);
      break;
    default:
      console.log(`event ${event.id} of type ${event.type} ignored`);
  }
}

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    if (!env.WEBHOOK_SIGNING_SECRET) return Response.json({ error: 'not_configured' }, { status: 500 });
    const raw = await req.text(); // the raw body: never parse and re-serialise before checking the signature
    const problem = await checkSignature(env.WEBHOOK_SIGNING_SECRET, req.headers.get(env.WEBHOOK_SIGNATURE_HEADER || 'x-signature'), raw);
    if (problem) return Response.json({ error: problem }, { status: 400 });
    let event: { id: string; type: string; data?: unknown };
    try {
      event = JSON.parse(raw);
    } catch {
      return Response.json({ error: 'bad_json' }, { status: 400 });
    }
    await handleEvent(event);
    return Response.json({ received: true, id: event.id, type: event.type });
  },
};
