// Handler contract, form 3: Deno.serve(handler) is captured; no port is opened.
Deno.serve((req: Request) => new Response(JSON.stringify({ form: 'serve', path: new URL(req.url).pathname }), { headers: { 'content-type': 'application/json' } }));
