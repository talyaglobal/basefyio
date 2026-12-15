// Handler contract, form 2: a default-exported function.
export default async (req: Request) => new Response(JSON.stringify({ form: 'function', method: req.method }), { headers: { 'content-type': 'application/json' } });
