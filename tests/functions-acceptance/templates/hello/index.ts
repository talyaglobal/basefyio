// Handler for a basefyio Function. Deploy with:  basefyio functions deploy hello
export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    const { name = 'world' } = await req.json().catch(() => ({}));
    return Response.json({ message: `Hello, ${name}!`, function: env.BASEFYIO_FUNCTION_NAME });
  },
};
