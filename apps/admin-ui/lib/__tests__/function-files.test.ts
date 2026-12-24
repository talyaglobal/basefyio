import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import functions from '@/messages/en/functions.json';
import { buildFileTree, filePathProblem, filesDiffer, hasEntrypoint, isBinaryFile, onActiveVersionChange } from '../function-files';
import { bytesToText, packTarGz, textToBytes, unpackTarGz } from '../functions-archive';

const t = createTranslator({ locale: 'en', messages: functions, namespace: 'code.path' });

describe('filePathProblem', () => {
  it('accepts normal paths', () => {
    expect(filePathProblem('lib/util.ts', [], t)).toBeNull();
    expect(filePathProblem('_shared/db.ts', [], t)).toBeNull();
    expect(filePathProblem('data.json', ['index.ts'], t)).toBeNull();
  });
  it('rejects bad paths', () => {
    for (const p of ['', '/abs.ts', 'a\\b.ts', '../x.ts', 'a/../b.ts', 'a//b.ts', './a.ts', '_bf_x.ts', 'out/a.js', 'out', 'x'.repeat(256)]) {
      expect(filePathProblem(p, [], t), p).not.toBeNull();
    }
  });
  it('rejects duplicates and file/folder clashes', () => {
    expect(filePathProblem('a.ts', ['a.ts'], t)).toMatch(/already exists/);
    expect(filePathProblem('lib', ['lib/a.ts'], t)).toMatch(/folder/);
    expect(filePathProblem('lib/a.ts/b.ts', ['lib/a.ts'], t)).toMatch(/is a file/);
  });
});

describe('binary detection and entrypoints', () => {
  it('flags known extensions and invalid UTF-8', () => {
    expect(isBinaryFile('m.wasm', textToBytes('x'))).toBe(true);
    expect(isBinaryFile('a.txt', new Uint8Array([0xff, 0xfe, 0x41]))).toBe(true);
    expect(isBinaryFile('a.ts', textToBytes('héllo'))).toBe(false);
  });
  it('knows entrypoints', () => {
    expect(hasEntrypoint(['lib/a.ts', 'index.mjs'])).toBe(true);
    expect(hasEntrypoint(['lib/index.ts'])).toBe(false);
  });
});

describe('buildFileTree', () => {
  it('nests folders first', () => {
    const tree = buildFileTree(['index.ts', 'lib/a.ts', 'lib/deep/b.ts', 'a.json']);
    expect(tree.map((n) => n.name)).toEqual(['lib', 'a.json', 'index.ts']);
    const lib = tree[0];
    expect(lib.kind === 'dir' && lib.children.map((c) => c.path)).toEqual(['lib/deep', 'lib/a.ts']);
  });
});

describe('pack and unpack of an edited file list', () => {
  it('round-trips text and binary files', async () => {
    const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    const packed = await packTarGz([
      { path: 'index.ts', data: textToBytes('export {}') },
      { path: 'lib/greet.ts', data: textToBytes('x') },
      { path: 'm.wasm', data: wasm },
    ]);
    const files = await unpackTarGz(packed);
    expect(files.map((f) => f.path)).toEqual(['index.ts', 'lib/greet.ts', 'm.wasm']);
    expect(bytesToText(files[0].data)).toBe('export {}');
    expect([...files[2].data]).toEqual([...wasm]);
  });
});

describe('filesDiffer', () => {
  const file = (path: string, text: string, binary = false) => ({ path, text, binary });
  const opened = new Map<string, string | null>([['index.ts', 'a'], ['logo.png', null]]);
  it('is false for the files as opened, binary ones included', () => {
    expect(filesDiffer([file('index.ts', 'a'), file('logo.png', '', true)], opened)).toBe(false);
  });
  it('is true after an edit, an added, a removed and a renamed file', () => {
    expect(filesDiffer([file('index.ts', 'b'), file('logo.png', '', true)], opened)).toBe(true);
    expect(filesDiffer([file('index.ts', 'a'), file('logo.png', '', true), file('x.ts', '')], opened)).toBe(true);
    expect(filesDiffer([file('index.ts', 'a')], opened)).toBe(true);
    expect(filesDiffer([file('index.ts', 'a'), file('icon.png', '', true)], opened)).toBe(true);
  });
});

describe('onActiveVersionChange', () => {
  it('keeps the version just deployed, loads another one, and never replaces typed code', () => {
    expect(onActiveVersionChange(4, 4, true)).toBe('keep');
    expect(onActiveVersionChange(null, 4, false)).toBe('keep');
    expect(onActiveVersionChange(5, 4, false)).toBe('load');
    expect(onActiveVersionChange(5, 4, true)).toBe('tell');
  });
});
