import { describe, expect, it } from 'vitest';
import {
  buildTar,
  bytesToText,
  findEntrypoint,
  gunzip,
  isSafeArchivePath,
  packTarGz,
  packWithEntry,
  parseTar,
  textToBytes,
  unpackTarGz,
} from '../functions-archive';

const file = (path: string, text: string) => ({ path, data: textToBytes(text) });

describe('tar pack and unpack', () => {
  it('round-trips files through tar.gz', async () => {
    const packed = await packTarGz([file('index.ts', 'export {}\n'), file('lib/util.ts', 'x'.repeat(1500))]);
    expect(packed[0]).toBe(0x1f);
    expect(packed[1]).toBe(0x8b);
    const files = await unpackTarGz(packed);
    expect(files.map((f) => f.path)).toEqual(['index.ts', 'lib/util.ts']);
    expect(bytesToText(files[0].data)).toBe('export {}\n');
    expect(files[1].data.length).toBe(1500);
  });

  it('writes a plain ustar archive: 512-byte blocks, regular files, valid checksum', () => {
    const tar = buildTar([file('index.ts', 'hello')]);
    expect(tar.length % 512).toBe(0);
    expect(tar.length).toBe(512 + 512 + 1024);
    const header = tar.subarray(0, 512);
    expect(new TextDecoder().decode(header.subarray(257, 262))).toBe('ustar');
    expect(String.fromCharCode(header[156])).toBe('0');
    const stored = parseInt(new TextDecoder().decode(header.subarray(148, 154)), 8);
    const copy = header.slice();
    copy.fill(0x20, 148, 156);
    expect(copy.reduce((a, b) => a + b, 0)).toBe(stored);
  });

  it('handles empty files and multi-byte text', async () => {
    const files = await unpackTarGz(await packTarGz([file('a.ts', ''), file('b.ts', 'caf\u00e9 \u2615')]));
    expect(bytesToText(files[0].data)).toBe('');
    expect(bytesToText(files[1].data)).toBe('caf\u00e9 \u2615');
  });

  it('splits long paths into prefix and name', async () => {
    const path = `${'d'.repeat(60)}/${'e'.repeat(60)}/file.ts`;
    const files = await unpackTarGz(await packTarGz([file('index.ts', ''), file(path, 'ok')]));
    expect(files.map((f) => f.path)).toContain(path);
  });

  it('refuses unsafe, duplicate and over-long paths', () => {
    for (const bad of ['../x', '/abs', 'a//b', 'a\\b', './x', '']) {
      expect(isSafeArchivePath(bad)).toBe(false);
      expect(() => buildTar([file(bad, 'x')])).toThrow();
    }
    expect(() => buildTar([file('a.ts', ''), file('a.ts', '')])).toThrow(/Duplicate/);
    expect(() => buildTar([file('x'.repeat(300), '')])).toThrow(/too long/);
  });

  it('skips directories and ignores a ./ prefix when reading', () => {
    const tar = buildTar([file('index.ts', 'a')]);
    const header = tar.slice(0, 512);
    header.set(textToBytes('./index.ts\0'), 0);
    const dir = header.slice();
    dir[156] = 0x35; // '5' = directory
    dir.set(new Uint8Array(12).fill(0x30), 124);
    const merged = new Uint8Array(tar.length + 512);
    merged.set(dir, 0);
    merged.set(header, 512);
    merged.set(tar.subarray(512), 1024);
    expect(parseTar(merged).map((f) => f.path)).toEqual(['index.ts']);
  });

  it('rejects a truncated archive and non-gzip input', async () => {
    const tar = buildTar([file('index.ts', 'x'.repeat(2000))]);
    expect(() => parseTar(tar.subarray(0, 700))).toThrow(/truncated/);
    await expect(gunzip(textToBytes('not gzip'))).rejects.toThrow();
  });

  it('finds the entrypoint, preferring index.ts', () => {
    expect(findEntrypoint([file('index.js', ''), file('index.ts', '')])?.path).toBe('index.ts');
    expect(findEntrypoint([file('index.mjs', '')])?.path).toBe('index.mjs');
    expect(findEntrypoint([file('lib/index.ts', '')])).toBeNull();
  });

  it('packWithEntry replaces the entrypoint and keeps the other files', async () => {
    const packed = await packWithEntry('index.ts', 'new', [file('index.ts', 'old'), file('util.ts', 'u')]);
    const files = await unpackTarGz(packed);
    expect(files.map((f) => f.path).sort()).toEqual(['index.ts', 'util.ts']);
    expect(bytesToText(files.find((f) => f.path === 'index.ts')!.data)).toBe('new');
  });
});
