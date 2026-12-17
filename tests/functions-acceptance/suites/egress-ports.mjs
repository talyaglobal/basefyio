// Stage 17: TCP egress by exact host:port grant. Skipped where the server does not offer it (EDGE_FUNCTIONS_TCP_EGRESS).
// The project's allow-list is saved first and put back after every case.
//   ACC_TCP_TARGET   host that accepts TCP on every port (default portquiz.net)
import { eq, ok, skip } from '../lib/t.mjs';

export const fns = { 'net-tcp': 'key' };
const TARGET = process.env.ACC_TCP_TARGET || 'portquiz.net';

async function available(c) {
  const r = await c.cp('GET', c.fp('/egress'));
  if (r.status !== 200) throw new Error(`GET egress ${r.status}`);
  if (!r.json?.tcp?.available) skip('host:port grants are not available on this server (EDGE_FUNCTIONS_TCP_EGRESS)');
  return r.json;
}
async function withHosts(c, extra, fn) {
  const before = (await available(c)).hosts;
  const put = await c.cp('PUT', c.fp('/egress'), { hosts: [...before, ...extra] });
  eq(put.status, 200, `PUT egress ${put.text.slice(0, 160)}`);
  try {
    // The list is part of the function's environment; the next call reloads it.
    return await fn(put.json.hosts);
  } finally {
    await c.cp('PUT', c.fp('/egress'), { hosts: before });
  }
}
const tcp = (c, host, port) => c.call('acc-net-tcp', { query: `h=${encodeURIComponent(host)}&p=${port}` });
const refusedBy = (r, re) => ok(r.json?.outcome === 'error' && re.test(r.json.error), 'expected a proxy refusal, got ' + JSON.stringify(r.json));
const badGrant = async (c, grant, re) => {
  const before = (await available(c)).hosts;
  const r = await c.cp('PUT', c.fp('/egress'), { hosts: [...before, grant] });
  if (r.status === 200) await c.cp('PUT', c.fp('/egress'), { hosts: before });
  eq(r.status, 400, `PUT ${grant}`);
  ok(re.test(r.text), `reason for ${grant}: ${r.text.slice(0, 200)}`);
};

export const tests = [
  { id: 'P1', area: 'egress ports', name: 'GET egress lists the safe TCP ports, never a mail port', run: async (c) => {
    const e = await available(c);
    for (const p of [5432, 3306, 6379, 27017]) ok(e.tcp.ports.includes(p), `port ${p}`);
    for (const p of [25, 465, 587, 2525]) ok(!e.tcp.ports.includes(p), `mail port ${p}`);
  } },
  { id: 'P2', area: 'egress ports', name: 'a granted host:port opens through the proxy', run: async (c) => {
    await withHosts(c, [`${TARGET}:5432`], async (hosts) => {
      ok(hosts.includes(`${TARGET}:5432`), 'grant stored');
      const r = await tcp(c, TARGET, 5432);
      eq(r.json?.outcome, 'connected', JSON.stringify(r.json));
    });
  } },
  { id: 'P3', area: 'egress ports', name: 'the same host on a port that is not granted is refused', run: async (c) => {
    await withHosts(c, [`${TARGET}:5432`], async () => refusedBy(await tcp(c, TARGET, 3306), /egress proxy refused .*403.*not granted/));
  } },
  { id: 'P4', area: 'egress ports', name: 'a host:port grant does not open other hosts on that port', run: async (c) => {
    await withHosts(c, [`${TARGET}:5432`], async () => refusedBy(await tcp(c, 'example.com', 5432), /egress proxy refused .*403/));
  } },
  { id: 'P5', area: 'egress ports', name: 'mail ports are refused at run time with no grant possible', run: async (c) => {
    for (const p of [25, 465, 587]) refusedBy(await tcp(c, 'smtp.gmail.com', p), /egress proxy refused .*403.*mail port/);
  } },
  ...[
    ['a mail port', 'smtp.example.com:587', /mail/i],
    ['port 25', 'smtp.example.com:25', /mail/i],
    ['a port outside the safe set', 'example.com:2222', /port/i],
    ['a private address', '10.0.0.1:5432', /public|private|address/i],
    ['the metadata address', '169.254.169.254:6379', /public|private|address/i],
    ['IPv4-mapped IPv6 loopback', '[::ffff:127.0.0.1]:6379', /public|private|address|not a valid/i],
    ['a wildcard', '*.example.com:5432', /wildcard|exact|not a valid/i],
    ['port 443 (needs no port)', 'example.com:443', /no port|443/i],
  ].map(([n, g, re], i) => ({ id: `P6-${i + 1}`, area: 'egress ports', name: `grant refused: ${n}`, run: (c) => badGrant(c, g, re) })),
];
