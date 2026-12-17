// Stage 15: per-function CORS, the per-address limit of public functions, and work after the response.
import { eq, ok, relay } from '../lib/t.mjs';

export const fns = { opts: { dir: 'echo', authMode: 'public' } };
const ORIGIN = 'https://app.example.com';
const setOpts = async (c, body) => {
  await c.ensure('opts');
  const r = await c.cp('PATCH', c.fp('/acc-opts'), body);
  ok(r.status < 300, `PATCH ${r.status} ${r.text.slice(0, 160)}`);
  return r.json;
};
const preflight = (c, origin) => c.call('acc-opts', { method: 'OPTIONS', auth: 'none', scoped: true, headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-custom' } });

export const tests = [
  { id: 'X1', area: 'stage15', name: 'custom CORS: the preflight answers from the function\'s list; other origins get no allow headers', run: async (c) => {
    const view = await setOpts(c, { cors: { origins: [ORIGIN], maxAge: 600 }, rateLimit: null });
    eq(view?.cors?.mode, 'custom', 'cors in the function view');
    const yes = await preflight(c, ORIGIN);
    eq(yes.status, 204); eq(yes.headers.get('access-control-allow-origin'), ORIGIN); eq(yes.headers.get('access-control-max-age'), '600');
    ok(/apikey/i.test(yes.headers.get('access-control-allow-headers') ?? ''), 'client library headers allowed');
    const no = await preflight(c, 'https://other.example.net');
    eq(no.status, 204); eq(no.headers.get('access-control-allow-origin'), null, 'origin off the list');
    const call = await c.call('acc-opts', { auth: 'none', scoped: true, headers: { origin: ORIGIN } });
    eq(call.status, 200); eq(call.headers.get('access-control-allow-origin'), ORIGIN);
  } },
  { id: 'X2', area: 'stage15', name: 'CORS mode "function": the function answers its own preflight', run: async (c) => {
    await setOpts(c, { cors: { mode: 'function' } });
    const r = await preflight(c, ORIGIN);
    eq(r.status, 200, 'the function answered'); eq(r.json?.method, 'OPTIONS');
    await setOpts(c, { cors: null });
    const back = await preflight(c, ORIGIN);
    eq(back.status, 204, 'platform default again'); eq(back.buf.length, 0);
  } },
  { id: 'X3', area: 'stage15', name: 'per-address limit of a public function: 429 rate_limited with Retry-After', run: async (c) => {
    await setOpts(c, { cors: null, rateLimit: { perMinute: 3 } });
    let over = null;
    for (let i = 0; i < 8 && !over; i++) { const r = await c.call('acc-opts', { auth: 'none', scoped: true }); if (r.status === 429) over = r; else eq(r.status, 200); }
    ok(over, 'no 429 within 8 calls');
    relay(over, 429, 'rate_limited'); ok(Number(over.headers.get('retry-after')) >= 1, 'Retry-After');
    await setOpts(c, { rateLimit: null });
    c.note = 'behind the load balancer every caller may share one address; the limit then acts per function';
  } },
  { id: 'X4', area: 'stage15', name: 'rateLimit is refused on a function that needs a key', run: async (c) => {
    await c.ensure('opts');
    const r = await c.cp('PATCH', c.fp('/acc-opts'), { authMode: 'key', rateLimit: { perMinute: 5 } });
    eq(r.status, 400);
  } },
  { id: 'X5', area: 'stage15', name: 'EdgeRuntime.waitUntil work finishes after the response', run: async (c) => {
    const tag = Math.random().toString(36).slice(2, 10);
    const a = await c.call('acc-opts', { path: '/after', query: `tag=${tag}`, auth: 'none', scoped: true });
    eq(a.status, 200); eq(a.json?.edgeRuntime, 'function');
    await new Promise((r) => setTimeout(r, 1000));
    const b = await c.call('acc-opts', { path: '/after-read', query: `tag=${tag}`, auth: 'none', scoped: true });
    eq(b.json?.done, true, 'background work done (same process; a cold start in between would also read false)');
  } },
];
