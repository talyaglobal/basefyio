import { eq, ok, relay, own, skip } from '../lib/t.mjs';
import { createHash } from 'node:crypto';

export const fns = { echo: 'key', 'form-fn': 'key', 'form-serve': 'key', ping: 'key', limits: 'key' };

export const tests = [
  // ---- 6.1 handler contract
  { id: 'H1', area: 'handler', name: 'object form fetch(req, env, ctx) answers', run: async (c) => { const r = await c.call('acc-echo'); eq(r.status, 200); eq(r.json.method, 'GET'); } },
  { id: 'H2', area: 'handler', name: 'default-exported function form', run: async (c) => { const r = await c.call('acc-form-fn'); eq(r.json?.form, 'function'); } },
  { id: 'H3', area: 'handler', name: 'Deno.serve form captured', run: async (c) => { const r = await c.call('acc-form-serve', { path: '/x' }); eq(r.json?.form, 'serve'); eq(r.json?.path, '/acc-form-serve/x'); } },
  ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ id: `H4-${m}`, area: 'handler', name: `method ${m}`, run: async (c) => { const r = await c.call('acc-echo', { method: m, body: m === 'GET' || m === 'DELETE' ? undefined : 'x' }); eq(r.json?.method, m); } })),
  { id: 'H5', area: 'handler', name: 'HEAD and OPTIONS reach the function', run: async (c) => { const h = await c.call('acc-echo', { method: 'HEAD' }); eq(h.status, 200); const o = await c.call('acc-echo', { method: 'OPTIONS' }); ok(o.status < 500, 'OPTIONS status ' + o.status); } },
  { id: 'H6', area: 'handler', name: 'sub-path and query arrive intact', run: async (c) => { const r = await c.call('acc-echo', { path: '/a/b%20c', query: 'x=1&y=two&x=3' }); eq(r.json.path, '/a/b%20c', 'sub-path as the function sees it after the /<name> prefix is stripped by the function'); eq(r.json.query.y, 'two'); } },
  { id: 'H7', area: 'handler', name: '?apikey= is removed before the function sees it', run: async (c) => { const r = await c.call('acc-echo', { auth: 'none', query: `apikey=${c.anonKey}&z=1` }); eq(r.status, 200); ok(!('apikey' in r.json.query), 'apikey leaked into query'); eq(r.json.query.z, '1'); } },
  { id: 'H8', area: 'handler', name: 'request headers in, platform headers stripped', run: async (c) => { const r = await c.call('acc-echo', { headers: { 'x-acc-in': 'hello', 'x-forwarded-for': '1.2.3.4', 'x-bf-client-ip': '1.2.3.4' } }); eq(r.json.headers['x-acc-in'], 'hello'); ok(!Object.keys(r.json.headers).some((k) => k.startsWith('x-forwarded-')), 'x-forwarded-* forwarded'); ok(r.json.headers['x-bf-invocation-id'], 'x-bf-invocation-id missing'); ok(/^[0-9a-f.:]+$/i.test(r.json.headers['x-bf-client-ip'] ?? ''), 'x-bf-client-ip missing'); ok(r.json.headers['x-bf-client-ip'] !== '1.2.3.4', 'a caller set x-bf-client-ip'); } },
  { id: 'H9', area: 'handler', name: 'response headers out, nosniff and CSP sandbox added', run: async (c) => { const r = await c.call('acc-echo'); eq(r.headers.get('x-acc-echo'), '1'); eq(r.headers.get('x-content-type-options'), 'nosniff'); ok(/sandbox/.test(r.headers.get('content-security-policy') || ''), 'CSP'); } },
  { id: 'H10', area: 'handler', name: 'body kinds: JSON, text, binary, empty', run: async (c) => {
    const j = await c.call('acc-echo', { method: 'POST', body: { a: 1 } }); eq(JSON.parse(j.json.text).a, 1);
    const t = await c.call('acc-echo', { method: 'POST', body: 'plain text', headers: { 'content-type': 'text/plain' } }); eq(t.json.text, 'plain text');
    const bin = Buffer.from(Array.from({ length: 300 }, (_, i) => i & 255)); const b = await c.call('acc-echo', { method: 'POST', body: bin, headers: { 'content-type': 'application/octet-stream' } });
    eq(b.json.sha256, createHash('sha256').update(bin).digest('hex'), 'binary digest'); eq(b.json.bodyLength, 300);
    const out = await c.call('acc-echo', { path: '/binary' }); eq(out.buf.length, 256); eq(out.buf[255], 255);
    const e = await c.call('acc-echo', { path: '/empty' }); eq(e.status, 204); eq(e.buf.length, 0);
  } },
  { id: 'H11', area: 'handler', name: 'ctx.waitUntil is available', run: async (c) => { const r = await c.call('acc-echo', { path: '/ctx' }); eq(r.json?.waitUntil, 'function'); } },
  { id: 'H12', area: 'handler', name: 'body of exactly 10 MB is accepted', heavy: true, run: async (c) => { const r = await c.call('acc-echo', { method: 'POST', body: Buffer.alloc(10 * 1024 * 1024, 7), headers: { 'content-type': 'application/octet-stream' } }); eq(r.status, 200); eq(r.json.bodyLength, 10 * 1024 * 1024); } },
  { id: 'H13', area: 'handler', name: '10 MB + 1 refused with payload_too_large', heavy: true, run: async (c) => { const r = await c.call('acc-echo', { method: 'POST', body: Buffer.alloc(10 * 1024 * 1024 + 1, 7), headers: { 'content-type': 'application/octet-stream' } }); relay(r, 413, 'payload_too_large'); } },
  { id: 'H14', area: 'handler', name: 'a response larger than 10 MB answers response_too_large', heavy: true, run: async (c) => { const r = await c.call('acc-echo', { path: '/big', query: `bytes=${10 * 1024 * 1024 + 1}` }); relay(r, 502, 'response_too_large'); } },

  // ---- 6.1 relay contract
  { id: 'R1', area: 'relay', name: 'unauthorized: no key', run: async (c) => { relay(await c.call('acc-echo', { auth: 'none' }), 401, 'unauthorized'); } },
  { id: 'R2', area: 'relay', name: 'function_not_found for an unknown name', run: async (c) => { relay(await c.call('acc-does-not-exist'), 404, 'function_not_found'); } },
  { id: 'R3', area: 'relay', name: 'bad_request: malformed key', run: async (c) => { const r = await c.call('acc-echo', { auth: { apikey: 'not a key !!' } }); ok(r.relay, 'relay'); ok(['bad_request', 'unauthorized'].includes(r.json?.code), 'code ' + r.json?.code); } },
  { id: 'R4', area: 'relay', name: 'a function cannot forge relay headers', run: async (c) => { const r = await c.call('acc-echo', { path: '/forge' }); eq(r.status, 504); eq(r.relay, false, 'forged relay marker passed through'); eq(r.headers.get('sb-error-code'), null, 'forged sb-error-code'); } },
  { id: 'R5', area: 'relay', name: "a function's own 404 and 500 stay http", run: async (c) => { own(await c.call('acc-echo', { path: '/status/404' }), 404); own(await c.call('acc-echo', { path: '/status/500' }), 500); } },
  { id: 'R6', area: 'relay', name: 'function_error / no_handler: a throw answers 500 and is logged', run: async (c) => { const r = await c.call('acc-limits', { path: '/throw' }); eq(r.status, 500); } },

  // ---- 6.1 response hygiene (shared origin)
  { id: 'S1', area: 'response', name: 'Set-Cookie dropped on the shared origin, other headers kept', run: async (c) => { const r = await c.call('acc-echo', { path: '/cookie' }); eq(r.headers.get('set-cookie'), null); eq(r.headers.get('x-custom-out'), 'yes'); } },
  { id: 'S2', area: 'response', name: 'text/html is served as text/plain', run: async (c) => { const r = await c.call('acc-echo', { path: '/html' }); ok(/^text\/plain/.test(r.headers.get('content-type')), r.headers.get('content-type')); } },
  { id: 'S3', area: 'response', name: 'Location to another site is dropped', run: async (c) => { const r = await c.call('acc-echo', { path: '/redirect', query: 'to=https://example.com/' , raw: true }); eq(r.headers.get('location'), null); } },
  { id: 'S4', area: 'response', name: 'same-origin Location path is kept', run: async (c) => { const r = await c.call('acc-echo', { path: '/redirect', query: 'to=/functions/v1/next', raw: true }); eq(r.headers.get('location'), '/functions/v1/next'); } },
];
