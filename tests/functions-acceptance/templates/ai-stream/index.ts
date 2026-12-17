// Streamed AI answer: sends the user's prompt to a model API with your secret key and streams the answer back
// as it is generated, so the app can show the first words at once. The key never reaches the app.
// Deploy:   basefyio functions deploy ai-stream --auth user     (only signed-in users can spend your model budget)
// Secrets:  AI_API_URL   the chat endpoint of your model provider that streams server-sent events
//           AI_API_KEY   your provider key, sent as a bearer token
//           AI_MODEL     optional, the model name the provider expects
// Body:     { "prompt": "..." }
// The answer streams within the plan's wall-clock limit per call (body included); keep answers inside it.
export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
    if (!env.AI_API_URL || !env.AI_API_KEY) return Response.json({ error: 'not_configured' }, { status: 500 });
    const { prompt } = await req.json().catch(() => ({}));
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) return Response.json({ error: 'prompt_required' }, { status: 400 });

    const upstream = await fetch(env.AI_API_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.AI_API_KEY}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ model: env.AI_MODEL || undefined, stream: true, messages: [{ role: 'user', content: prompt }] }),
      signal: req.signal, // the caller went away: stop paying for tokens
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      return Response.json({ error: 'upstream_error', status: upstream.status }, { status: 502 });
    }
    // Pass the stream through untouched: every chunk reaches the caller as soon as the provider sends it.
    return new Response(upstream.body, {
      headers: { 'content-type': upstream.headers.get('content-type') ?? 'text/event-stream', 'cache-control': 'no-cache' },
    });
  },
};
