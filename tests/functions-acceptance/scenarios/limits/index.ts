// Limit hits, one switch per limit. Every route is destructive on purpose and only the function's own sandbox suffers.
export default {
  async fetch(req: Request) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/[^/]+/, '') || '/'; // the platform keeps /<function-name> in front of the sub-path
    const what = path.replace(/^\//, '');
    if (what === 'sleep') { await new Promise((r) => setTimeout(r, Number(url.searchParams.get('ms') ?? 1000))); return new Response('slept'); }
    if (what === 'cpu') { const end = Date.now() + Number(url.searchParams.get('ms') ?? 3000); let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); return new Response('cpu ' + x); }
    if (what === 'memory') { const mb = Number(url.searchParams.get('mb') ?? 400); const keep: Uint8Array[] = []; for (let i = 0; i < mb; i++) { const b = new Uint8Array(1024 * 1024); b.fill(i & 255); keep.push(b); } return new Response('allocated ' + keep.length); }
    if (what === 'exit') { Deno.exit(1); }
    if (what === 'throw') throw new Error('acc-deliberate');
    if (what === 'ok') return new Response('ok');
    return new Response('unknown', { status: 404 });
  },
};
