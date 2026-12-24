import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { gunzipSync } from 'zlib';
import {
  FUNCTION_SLUG_RE,
  NOT_ENABLED_MESSAGE,
  PackError,
  chooseAuthMode,
  classifyInvokeResponse,
  encodeInvokeData,
  findSupabaseConfig,
  formatMappedError,
  freshLogs,
  mapControlPlaneError,
  packFunctionDir,
  parseEnvImport,
  parseHeaderArg,
  parseSecretArg,
  parseVerifyJwt,
  resolveFunctionDir,
  splitTarPath,
  tarFiles,
  validateFunctionName,
  validateSecretName,
} from '../lib/functions';

/** A small independent ustar reader, so the writer is checked against the format and not itself. */
function readTar(tar: Buffer): Array<{ path: string; data: string; mode: string; type: string; magic: string }> {
  const out = [];
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (s: number, l: number) => {
      const slice = h.subarray(s, s + l);
      const nul = slice.indexOf(0);
      return slice.subarray(0, nul === -1 ? l : nul).toString('utf8');
    };
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    expect(sum).toBe(parseInt(str(148, 8).trim(), 8));
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const prefix = str(345, 155);
    out.push({
      path: prefix ? `${prefix}/${str(0, 100)}` : str(0, 100),
      data: tar.subarray(off + 512, off + 512 + size).toString('utf8'),
      mode: str(100, 8),
      type: String.fromCharCode(h[156]),
      magic: str(257, 6),
    });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-fn-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, content = 'x') {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

describe('names', () => {
  it('uses the server slug rule and reserved words', () => {
    expect(FUNCTION_SLUG_RE.test('hello-world_1')).toBe(true);
    expect(validateFunctionName('hello')).toBeNull();
    expect(validateFunctionName('Hello')).not.toBeNull();
    expect(validateFunctionName('-a')).not.toBeNull();
    expect(validateFunctionName('a/b')).not.toBeNull();
    expect(validateFunctionName('secrets')).toMatch(/reserved/);
    expect(validateFunctionName('a'.repeat(64))).not.toBeNull();
  });
});

describe('tar writer', () => {
  it('writes plain ustar regular files, mode 0644, with valid checksums', () => {
    const tar = tarFiles([
      { path: 'index.ts', data: Buffer.from('export default {}') },
      { path: 'lib/util.ts', data: Buffer.alloc(600, 'a') },
    ]);
    expect(tar.length % 512).toBe(0);
    const entries = readTar(tar);
    expect(entries.map((e) => e.path)).toEqual(['index.ts', 'lib/util.ts']);
    for (const e of entries) {
      expect(e.type).toBe('0');
      expect(e.magic).toBe('ustar');
      expect(e.mode).toBe('0000644');
    }
    expect(entries[0].data).toBe('export default {}');
    expect(entries[1].data).toHaveLength(600);
    expect(tar.subarray(tar.length - 1024).every((b) => b === 0)).toBe(true);
  });

  it('splits a long path across prefix and name and refuses an impossible one', () => {
    const long = `${'d'.repeat(60)}/${'e'.repeat(60)}/file.ts`;
    const { prefix, name } = splitTarPath(long);
    expect(`${prefix}/${name}`).toBe(long);
    expect(readTar(tarFiles([{ path: long, data: Buffer.from('1') }]))[0].path).toBe(long);
    expect(() => splitTarPath('x'.repeat(120))).toThrow(PackError);
  });

  it('is deterministic', () => {
    const f = [{ path: 'index.ts', data: Buffer.from('a') }];
    expect(tarFiles(f).equals(tarFiles(f))).toBe(true);
  });
});

describe('packFunctionDir', () => {
  it('packs files at the archive root, sorted, and checks the entrypoint', async () => {
    write('hello/index.ts', 'export default {}');
    write('hello/lib/a.ts', 'a');
    const dir = path.join(tmp, 'hello');
    const r = await packFunctionDir(dir);
    expect(r.entrypoint).toBe('index.ts');
    expect(r.files).toEqual(['index.ts', 'lib/a.ts']);
    expect(readTar(gunzipSync(r.archive)).map((e) => e.path)).toEqual(['index.ts', 'lib/a.ts']);
  });

  it('refuses a directory without an entrypoint', async () => {
    write('f/main.ts');
    await expect(packFunctionDir(path.join(tmp, 'f'))).rejects.toThrow(/entrypoint/);
  });

  it('accepts index.js as the entrypoint', async () => {
    write('f/index.js');
    expect((await packFunctionDir(path.join(tmp, 'f'))).entrypoint).toBe('index.js');
  });

  it('refuses symlinks, with the path in the message', async () => {
    write('f/index.ts');
    write('f/real.ts');
    fs.symlinkSync(path.join(tmp, 'f/real.ts'), path.join(tmp, 'f/link.ts'));
    await expect(packFunctionDir(path.join(tmp, 'f'))).rejects.toThrow(/link\.ts is a symbolic link/);
  });

  it('refuses a directory symlink given as the target', async () => {
    write('f/index.ts');
    fs.symlinkSync(path.join(tmp, 'f'), path.join(tmp, 'g'));
    await expect(packFunctionDir(path.join(tmp, 'g'))).rejects.toThrow(/symbolic link/);
  });

  it('leaves out node_modules, .git, .DS_Store, ._ and .env files, and reports the .env files', async () => {
    write('f/index.ts');
    write('f/node_modules/x/index.js');
    write('f/.git/HEAD');
    write('f/.DS_Store');
    write('f/._index.ts'); // macOS on a disk without extended attributes
    write('f/.env');
    write('f/.env.local');
    const r = await packFunctionDir(path.join(tmp, 'f'));
    expect(r.files).toEqual(['index.ts']);
    expect(r.skipped.sort()).toEqual(['.env', '.env.local']);
  });

  it('warns when the entrypoint imports from outside the directory', async () => {
    write('f/index.ts', "import { x } from '../_shared/x.ts';\nexport default {}");
    const r = await packFunctionDir(path.join(tmp, 'f'));
    expect(r.warnings[0]).toMatch(/\.\.\//);
  });

  it('refuses a missing or empty directory', async () => {
    await expect(packFunctionDir(path.join(tmp, 'nope'))).rejects.toThrow(/not found/);
    fs.mkdirSync(path.join(tmp, 'empty'));
    await expect(packFunctionDir(path.join(tmp, 'empty'))).rejects.toThrow(/no files/);
  });
});

describe('resolveFunctionDir', () => {
  it('finds basefyio/functions/<name>, then supabase/functions/<name>', async () => {
    write('basefyio/functions/a/index.ts');
    write('supabase/functions/b/index.ts');
    expect((await resolveFunctionDir({ cwd: tmp, name: 'a' })).dir).toBe(path.join(tmp, 'basefyio/functions/a'));
    expect((await resolveFunctionDir({ cwd: tmp, name: 'b' })).dir).toBe(path.join(tmp, 'supabase/functions/b'));
    await expect(resolveFunctionDir({ cwd: tmp, name: 'c' })).rejects.toThrow(/functions new c/);
    await expect(resolveFunctionDir({ cwd: tmp })).rejects.toThrow(/function name/);
  });

  it('--dir alone names the function after the directory; --dir with a functions folder and a name picks the child', async () => {
    write('supabase/functions/hello/index.ts');
    const direct = await resolveFunctionDir({ cwd: tmp, dir: 'supabase/functions/hello' });
    expect(direct).toEqual({ dir: path.join(tmp, 'supabase/functions/hello'), name: 'hello' });
    const parent = await resolveFunctionDir({ cwd: tmp, dir: 'supabase/functions', name: 'hello' });
    expect(parent.dir).toBe(path.join(tmp, 'supabase/functions/hello'));
  });
});

describe('supabase layout and verify_jwt', () => {
  const toml = `
[api]
port = 54321

# comment
[functions.public-hook]
verify_jwt = false

[functions."quoted-name"]
verify_jwt = false # trailing comment

[functions.secured]
verify_jwt = true

[functions.other]
import_map = "./x.json"
`;

  it('reads verify_jwt per function and ignores the rest', () => {
    expect(parseVerifyJwt(toml)).toEqual({ 'public-hook': false, 'quoted-name': false, secured: true });
    expect(parseVerifyJwt('verify_jwt = false\n[auth]\nverify_jwt = false')).toEqual({});
  });

  it('finds config.toml for a supabase/functions/<name> tree only', async () => {
    write('supabase/config.toml', toml);
    write('supabase/functions/public-hook/index.ts');
    write('elsewhere/public-hook/index.ts');
    expect(await findSupabaseConfig(path.join(tmp, 'supabase/functions/public-hook'))).toContain('public-hook');
    expect(await findSupabaseConfig(path.join(tmp, 'elsewhere/public-hook'))).toBeNull();
  });

  it('chooses the mode: --auth, then --no-verify-jwt, then config.toml', () => {
    expect(chooseAuthMode({})).toEqual({});
    expect(chooseAuthMode({ auth: 'user' })).toEqual({ authMode: 'user', source: 'flag' });
    expect(chooseAuthMode({ verifyJwt: false })).toEqual({ authMode: 'public', source: 'no-verify-jwt' });
    expect(chooseAuthMode({ configVerifyJwt: false })).toEqual({ authMode: 'public', source: 'config.toml' });
    expect(chooseAuthMode({ auth: 'key', verifyJwt: false, configVerifyJwt: false }).authMode).toBe('key');
    expect(chooseAuthMode({ verifyJwt: true, configVerifyJwt: true })).toEqual({});
    expect(() => chooseAuthMode({ auth: 'admin' })).toThrow(/--auth must be/);
  });
});

describe('error mapping', () => {
  it('shows the server code and message', () => {
    const e = mapControlPlaneError(403, { statusCode: 403, code: 'FUNCTIONS_PLAN_REQUIRED', message: 'Upgrade your plan.' });
    expect(formatMappedError(e)).toBe('FUNCTIONS_PLAN_REQUIRED: Upgrade your plan.');
  });

  it('without a code shows just the message; arrays are joined', () => {
    expect(formatMappedError(mapControlPlaneError(400, { message: 'Bad' }))).toBe('Bad');
    expect(mapControlPlaneError(400, { message: ['a', 'b'] }).message).toBe('a; b');
  });

  it('404 with no body means Functions is not enabled', () => {
    for (const data of [undefined, '', null]) {
      expect(mapControlPlaneError(404, data).message).toBe(NOT_ENABLED_MESSAGE);
    }
  });

  it('404 from an unknown route means the same, but a coded 404 keeps its message', () => {
    expect(mapControlPlaneError(404, { message: 'Cannot GET /api/projects/p/functions', error: 'Not Found' }).message).toBe(NOT_ENABLED_MESSAGE);
    expect(formatMappedError(mapControlPlaneError(404, { code: 'FUNCTION_NOT_FOUND', message: 'Function not found' }))).toBe(
      'FUNCTION_NOT_FOUND: Function not found',
    );
    expect(mapControlPlaneError(404, { message: 'Function not found' }).message).toBe('Function not found');
  });

  it('falls back to the status', () => {
    expect(mapControlPlaneError(500, undefined).message).toBe('Request failed with status 500');
  });
});

describe('secrets', () => {
  it('parses NAME=value with = in the value', () => {
    expect(parseSecretArg('A=b=c')).toEqual({ name: 'A', value: 'b=c' });
    expect(parseSecretArg('EMPTY=')).toEqual({ name: 'EMPTY', value: '' });
    expect(() => parseSecretArg('NOVALUE')).toThrow(/NAME=value/);
    expect(() => parseSecretArg('=x')).toThrow(PackError);
  });

  it('validates names like the server', () => {
    expect(validateSecretName('STRIPE_KEY')).toBeNull();
    expect(validateSecretName('stripe')).not.toBeNull();
    expect(validateSecretName('1A')).not.toBeNull();
    expect(validateSecretName('BASEFYIO_X')).toMatch(/reserved/);
    expect(validateSecretName('SUPABASE_URL')).toMatch(/reserved/);
  });

  it('imports a dotenv file: quotes, comments, export, and skips reserved or invalid names', () => {
    const r = parseEnvImport(
      [
        '# comment',
        'STRIPE_KEY=sk_live_123',
        'QUOTED="hello world"',
        "SINGLE='it is'",
        'WITH_EQ=a=b',
        'EMPTY=',
        'BASEFYIO_API_URL=https://x',
        'SUPABASE_URL=https://y',
        'lower=1',
        'MULTI="line1\nline2"',
      ].join('\n'),
    );
    expect(r.secrets).toEqual({
      STRIPE_KEY: 'sk_live_123',
      QUOTED: 'hello world',
      SINGLE: 'it is',
      WITH_EQ: 'a=b',
      EMPTY: '',
      MULTI: 'line1\nline2',
    });
    expect(r.skipped.map((s) => s.name).sort()).toEqual(['BASEFYIO_API_URL', 'SUPABASE_URL', 'lower']);
  });
});

describe('invoke helpers', () => {
  const h = (map: Record<string, string>) => ({ get: (n: string) => map[n.toLowerCase()] ?? null });

  it('encodes --data: JSON as JSON, anything else as text, none as none', () => {
    expect(encodeInvokeData('{"a":1}')).toEqual({ body: '{"a":1}', contentType: 'application/json' });
    expect(encodeInvokeData('42').contentType).toBe('application/json');
    expect(encodeInvokeData('hello')).toEqual({ body: 'hello', contentType: 'text/plain; charset=utf-8' });
    expect(encodeInvokeData(undefined)).toEqual({});
  });

  it('parses --header', () => {
    expect(parseHeaderArg('X-A: b: c')).toEqual(['X-A', 'b: c']);
    expect(() => parseHeaderArg('nocolon')).toThrow(PackError);
    expect(() => parseHeaderArg('bad name: 1')).toThrow(/not a valid header name/);
  });

  it('classifies relay versus function errors by contract v1', () => {
    expect(classifyInvokeResponse(200, h({}), 'ok')).toEqual({ kind: 'ok', status: 200, text: 'ok' });
    expect(classifyInvokeResponse(404, h({ 'x-bf-relay-error': 'true' }), '{"code":"function_not_found","message":"no"}')).toEqual({
      kind: 'relay',
      status: 404,
      code: 'function_not_found',
      message: 'no',
    });
    expect(classifyInvokeResponse(429, h({ 'x-relay-error': 'TRUE' }), 'slow down')).toMatchObject({ kind: 'relay', message: 'slow down' });
    const nocode = classifyInvokeResponse(502, h({ 'x-relay-error': 'true' }), '{"code":null,"message":"m"}');
    expect(nocode).not.toHaveProperty('code');
    expect(classifyInvokeResponse(404, h({}), 'mine')).toEqual({ kind: 'http', status: 404, text: 'mine' });
  });
});

describe('logs', () => {
  it('drops entries already printed when a poll repeats the last timestamp', () => {
    const seen = new Set<string>();
    const a = { id: '1', ts: 't1', level: 'log', message: 'a' };
    const b = { id: '2', ts: 't1', level: 'log', message: 'b' };
    const c = { id: '3', ts: 't2', level: 'log', message: 'c' };
    expect(freshLogs([a, b], seen)).toHaveLength(2);
    expect(freshLogs([b, c], seen).map((x) => x.id)).toEqual(['3']);
    expect(freshLogs([a, b, c], seen)).toEqual([]);
  });
});
