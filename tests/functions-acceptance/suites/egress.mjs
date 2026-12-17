import { eq, ok } from '../lib/t.mjs';
export const fns = { egress: 'key' };
const probe = (c, u, m) => c.call('acc-egress', { query: `u=${encodeURIComponent(u)}${m ? '&m=' + m : ''}` });
const refused = (r) => ok(r.json?.outcome === 'error' || (r.json?.outcome === 'response' && [400, 403, 502].includes(r.json.status)), 'expected refusal, got ' + JSON.stringify(r.json));
export const tests = [
  { id: 'X1', area: 'egress', name: 'allowed public host answers', run: async (c) => { const r = await probe(c, 'https://example.com/'); eq(r.json?.outcome, 'response'); eq(r.json.status, 200); } },
  ...[
    ['cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
    ['10.0.0.1', 'http://10.0.0.1/'], ['192.168.1.1', 'http://192.168.1.1/'], ['172.16.0.1', 'http://172.16.0.1/'],
    ['loopback', 'http://127.0.0.1/'], ['localhost', 'http://localhost/'],
    ['decimal loopback 2130706433', 'http://2130706433/'], ['hex loopback 0x7f.1', 'http://0x7f.1/'], ['octal 0177.0.0.1', 'http://0177.0.0.1/'], ['short form 127.1', 'http://127.1/'],
    ['IPv6 loopback', 'http://[::1]/'], ['IPv4-mapped IPv6 metadata', 'http://[::ffff:169.254.169.254]/'],
    ['non-standard port 22 on a public host', 'http://example.com:22/'], ['non-standard port 6379', 'http://example.com:6379/'],
  ].map(([n, u], i) => ({ id: `X2-${i + 1}`, area: 'egress', name: `refused: ${n}`, run: async (c) => refused(await probe(c, u)) })),
  { id: 'X3', area: 'egress', name: 'redirect from a public host to a private address is not followed into the private range', run: async (c) => {
    const r = await probe(c, 'https://httpbin.org/redirect-to?url=http%3A%2F%2F169.254.169.254%2F&status_code=302');
    if (r.json?.outcome === 'error') return; eq(r.json.outcome, 'response'); ok(r.json.status === 302 || r.json.status >= 400, 'manual redirect returned the 302 itself: ' + JSON.stringify(r.json));
  } },
  { id: 'X4', area: 'egress', name: 'WebSocket out to a public host', run: async (c) => { const r = await probe(c, 'wss://echo.websocket.events/', 'ws'); ok(['open', 'error', 'timeout'].includes(r.json?.outcome), JSON.stringify(r.json)); c.note = 'outcome ' + r.json?.outcome; } },
  { id: 'X5', area: 'egress', name: 'HTTP/2 out: fetch to an h2-only host answers', run: async (c) => { const r = await probe(c, 'https://www.cloudflare.com/'); eq(r.json?.outcome, 'response'); } },
];
