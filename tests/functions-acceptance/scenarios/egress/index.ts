// Egress probe: tries the URL in ?u= and reports what happened, never the body.
export default {
  async fetch(req: Request) {
    const u = new URL(req.url).searchParams.get('u') ?? '';
    const mode = new URL(req.url).searchParams.get('m') ?? 'fetch';
    try {
      if (mode === 'ws') {
        const out = await new Promise<string>((res) => { const w = new WebSocket(u); const t = setTimeout(() => { try { w.close(); } catch { /* */ } res('timeout'); }, 6000); w.onopen = () => { clearTimeout(t); w.close(); res('open'); }; w.onerror = () => { clearTimeout(t); res('error'); }; });
        return Response.json({ outcome: out });
      }
      const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      await r.body?.cancel();
      return Response.json({ outcome: 'response', status: r.status, location: r.headers.get('location') });
    } catch (e) { return Response.json({ outcome: 'error', error: String((e as Error)?.message ?? e).slice(0, 160) }); }
  },
};
