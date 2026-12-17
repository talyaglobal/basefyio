import { eq, ok, skip } from '../lib/t.mjs';
import { targz, tar } from '../lib/tar.mjs';
import { gzipSync } from 'node:zlib';

export const fns = {};
const SRC = (v) => [{ path: 'index.ts', data: `export default { fetch: () => new Response('${v}') };` }];
const S = 'acc-deploy';

export const tests = [
  { id: 'D1', area: 'deploy', name: 'new function: deploy creates version 1 READY and active', run: async (c) => {
    await c.makeRoom(); const r = await c.deploy('deploy', SRC('v1')); eq(r.status < 300, true, 'deploy status ' + r.status + ' ' + r.text.slice(0, 120));
    eq(r.version.status, 'READY'); eq(r.version.number, 1); eq(r.version.active, true);
    eq((await c.call(S)).text, 'v1');
  } },
  { id: 'D2', area: 'deploy', name: 'second deploy becomes v2 and answers', run: async (c) => { const r = await c.deploy('deploy', SRC('v2')); eq(r.version.number, 2); eq((await c.call(S)).text, 'v2'); } },
  { id: 'D3', area: 'deploy', name: 'list shows the function; versions lists newest first', run: async (c) => {
    const l = await c.cp('GET', c.fp('')); eq(l.status, 200); const arr = Array.isArray(l.json) ? l.json : l.json?.functions ?? l.json?.items ?? []; ok(arr.some((f) => f.slug === S), 'function listed');
    const v = await c.cp('GET', c.fp(`/${S}/versions`)); eq(v.status, 200); const vs = Array.isArray(v.json) ? v.json : v.json?.versions ?? v.json?.items ?? []; eq(vs[0].number, 2);
  } },
  { id: 'D4', area: 'deploy', name: 'failed build is stored FAILED and the active version is unchanged', run: async (c) => {
    const r = await c.deploy('deploy', [{ path: 'index.ts', data: 'import x from "npm:acc-this-package-does-not-exist-9z@1";\nexport default { fetch: () => new Response(String(x)) };' }]);
    eq(r.status < 300, true, 'failed build is not an HTTP error, got ' + r.status); eq(r.version.status, 'FAILED'); ok(r.version.buildLog, 'build log present');
    eq((await c.call(S)).text, 'v2', 'still serving v2');
  } },
  { id: 'D5', area: 'deploy', name: 'rollback: activate v1 serves v1', run: async (c) => { const r = await c.cp('POST', c.fp(`/${S}/versions/1/activate`)); ok(r.status < 300, 'activate ' + r.status); eq((await c.call(S)).text, 'v1'); } },
  { id: 'D6', area: 'deploy', name: 'activating a FAILED version is refused (409)', run: async (c) => { const v = await c.cp('GET', c.fp(`/${S}/versions`)); const vs = Array.isArray(v.json) ? v.json : v.json?.versions ?? v.json?.items ?? []; const f = vs.find((x) => x.status === 'FAILED'); ok(f, 'a FAILED version exists'); eq((await c.cp('POST', c.fp(`/${S}/versions/${f.number}/activate`))).status, 409); } },
  { id: 'D7', area: 'deploy', name: 'activate=false stores READY without switching', run: async (c) => { const r = await c.deploy('deploy', SRC('v-inactive'), { activate: false }); eq(r.version.status, 'READY'); eq(r.version.active, false); eq((await c.call(S)).text, 'v1'); } },
  { id: 'D8', area: 'deploy', name: 'source download returns the stored archive', run: async (c) => { const r = await c.cp('GET', c.fp(`/${S}/versions/1/source`)); eq(r.status, 200); } },
  // archive attack set (each must be refused with the documented code and never produce a version)
  ...[
    ['traversal path', () => targz([{ path: '../evil.ts', data: 'x' }, { path: 'index.ts', data: 'export default {}' }]), 400, 'ARCHIVE_PATH'],
    ['absolute path', () => targz([{ path: '/etc/passwd', data: 'x' }, { path: 'index.ts', data: 'export default {}' }]), 400, 'ARCHIVE_PATH'],
    ['symlink entry', () => targz([{ path: 'index.ts', data: 'export default {}' }, { path: 'link', type: '2', linkname: '/etc/passwd' }]), 400, 'ARCHIVE_ENTRY_TYPE'],
    ['hardlink entry', () => targz([{ path: 'index.ts', data: 'export default {}' }, { path: 'hl', type: '1', linkname: 'index.ts' }]), 400, 'ARCHIVE_ENTRY_TYPE'],
    ['duplicate path', () => targz([{ path: 'index.ts', data: 'a' }, { path: 'index.ts', data: 'b' }]), 400, 'ARCHIVE_DUPLICATE'],
    ['no entrypoint', () => targz([{ path: 'main.ts', data: 'x' }]), 400, 'ARCHIVE_NO_ENTRYPOINT'],
    ['not gzip', () => Buffer.from('this is not gzip at all'), 400, 'ARCHIVE_NOT_GZIP'],
    ['corrupt gzip', () => { const g = targz([{ path: 'index.ts', data: 'x'.repeat(5000) }]); return g.subarray(0, g.length - 20); }, 400, 'ARCHIVE_CORRUPT'],
    ['empty archive', () => gzipSync(tar([])), 400, 'ARCHIVE_EMPTY'],
    ['decompression bomb (ratio)', () => targz([{ path: 'index.ts', data: 'export default {}' }, { path: 'zeros.bin', data: Buffer.alloc(3 * 1024 * 1024, 0) }]), 400, 'ARCHIVE_RATIO'],
  ].map(([name, mk, status, code], i) => ({ id: `D9-${i + 1}`, area: 'archive', name: `refused: ${name}`, run: async (c) => {
    const r = await c.cp('POST', c.fp(`/acc-deploy-bad/deploy?authMode=key`), mk(), { 'content-type': 'application/gzip' });
    eq(r.status, status, 'status ' + r.text.slice(0, 160)); ok(JSON.stringify(r.json).includes(code), `code ${code} in ${r.text.slice(0, 160)}`);
  } })),
  { id: 'D10', area: 'archive', name: 'wrong media type refused 415', run: async (c) => { const r = await c.cp('POST', c.fp('/acc-deploy-bad/deploy?authMode=key'), targz(SRC('x')), { 'content-type': 'text/plain' }); eq(r.status, 415); } },
  { id: 'D11', area: 'archive', name: 'no version or function was created by any refused upload', run: async (c) => { const r = await c.cp('GET', c.fp('/acc-deploy-bad/versions')); ok([404, 400].includes(r.status) || (Array.isArray(r.json) && r.json.length === 0), 'status ' + r.status); } },
  { id: 'D12', area: 'deploy', name: 'delete removes the function; calls answer function_not_found', run: async (c) => { const d = await c.remove('deploy'); ok(d.status < 300, 'delete ' + d.status); const r = await c.call(S); eq(r.status, 404); eq(r.json?.code, 'function_not_found'); } },
  { id: 'D13', area: 'deploy', name: '61st deploy in an hour is refused', heavy: true, run: async () => skip('not run on production: needs 60 deploys; run on staging (documented)') },
  { id: 'D14', area: 'deploy', name: 'lockfile honoured: a matching deno.lock deploys and runs, a mismatching one fails the build and keeps the active version', run: async (c) => {
    // deno.lock v5 as `deno install --entrypoint index.ts` writes it for the import below (ms 2.1.3 is long past the one-day age floor)
    const lock = JSON.stringify({ version: '5', specifiers: { 'npm:ms@2.1.3': '2.1.3' }, npm: { 'ms@2.1.3': { integrity: 'sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==' } } }, null, 2) + '\n';
    const src = (spec) => [
      { path: 'index.ts', data: `import ms from '${spec}';\nexport default { fetch: () => new Response(String(ms('2 days'))) };\n` },
      { path: 'deno.lock', data: lock },
    ];
    try {
      await c.makeRoom();
      const good = await c.deploy('lock', src('npm:ms@2.1.3'));
      eq(good.status < 300, true, 'deploy status ' + good.status + ' ' + good.text.slice(0, 160));
      eq(good.version.status, 'READY', 'matching lockfile builds: ' + (good.version.buildLog ?? '').slice(-300));
      const goodNumber = good.version.number;
      const a = await c.call('acc-lock'); eq(a.status, 200, a.text.slice(0, 160)); eq(a.text, '172800000');
      // the lock pins ms@2.1.3 only: an import of another version no longer matches it
      const bad = await c.deploy('lock', src('npm:ms@2.1.2'));
      eq(bad.status < 300, true, 'a failed build is not an HTTP error, got ' + bad.status);
      eq(bad.version.status, 'FAILED', 'mismatching lockfile must fail the build');
      const b = await c.call('acc-lock'); eq(b.status, 200); eq(b.text, '172800000', 'still serving the previous version');
      const v = await c.cp('GET', c.fp('/acc-lock/versions')); const vs = Array.isArray(v.json) ? v.json : v.json?.versions ?? v.json?.items ?? [];
      eq(vs.find((x) => x.active)?.number, goodNumber, 'active version unchanged');
      ok(String(bad.version.buildLog ?? '').includes("deno.lock does not match the function's imports"), 'build log names the mismatch: ' + String(bad.version.buildLog ?? '').slice(-300));
    } finally { await c.remove('lock').catch(() => {}); }
  } },
];
