// Transactional mail through your mail provider's HTTPS API (outbound mail ports are closed; HTTPS is the way).
// Deploy:   basefyio functions deploy send-mail            (callers send a project key; use --auth user for signed-in users)
// Secrets:  MAIL_API_URL   the provider's "send" endpoint        MAIL_API_KEY   your provider key (bearer token)
//           MAIL_FROM      the sender, an address on a domain you verified with the provider
// Body:     { "to": "someone@example.com", "subject": "...", "text": "...", "html": "<p>...</p>" }
// Most providers accept this JSON shape; adapt `message` below if yours names the fields differently.
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    if (!env.MAIL_API_URL || !env.MAIL_API_KEY || !env.MAIL_FROM) return Response.json({ error: 'not_configured' }, { status: 500 });
    const { to, subject, text, html } = await req.json().catch(() => ({}));
    if (typeof to !== 'string' || !EMAIL.test(to)) return Response.json({ error: 'bad_recipient' }, { status: 400 });
    if (typeof subject !== 'string' || !subject || subject.length > 200 || (typeof text !== 'string' && typeof html !== 'string')) {
      return Response.json({ error: 'subject_and_text_required' }, { status: 400 });
    }

    const message = { from: env.MAIL_FROM, to: [to], subject, text, html };
    const res = await fetch(env.MAIL_API_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MAIL_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(message),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return Response.json({ error: 'provider_rejected', status: res.status }, { status: 502 });
    return Response.json({ sent: true, id: json?.id ?? json?.messageId ?? null });
  },
};
