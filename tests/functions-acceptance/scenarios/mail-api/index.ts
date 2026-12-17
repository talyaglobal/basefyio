// M11 template: mail through an HTTPS mail API. The provider call is a plain fetch with a bearer key from a secret
// (ACC_MAIL_KEY). Without a key the provider answers 401 with a JSON error: the path and the error mapping are exercised.
export default {
  async fetch(_req: Request, env: Record<string, string>) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: `Bearer ${env.ACC_MAIL_KEY ?? 'acc-no-key'}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'acc@example.com', to: ['delivered@resend.dev'], subject: 'acc', html: '<p>acc</p>' }),
    });
    const j = await r.json().catch(() => ({}));
    return Response.json({ providerStatus: r.status, providerName: j?.name ?? null, accepted: r.status === 200 });
  },
};
