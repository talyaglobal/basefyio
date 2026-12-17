// M8 template: scheduled clean-up. Tells a schedule call from a caller with x-bf-trigger and answers what it would do.
export default {
  async fetch(req: Request, env: Record<string, string>) {
    const trigger = req.headers.get('x-bf-trigger') ?? 'http';
    const body = await req.json().catch(() => ({}));
    console.log('acc-cleanup', trigger, JSON.stringify(body));
    return Response.json({ trigger, ran: true, payload: body, fn: env.BASEFYIO_FUNCTION_NAME });
  },
};
