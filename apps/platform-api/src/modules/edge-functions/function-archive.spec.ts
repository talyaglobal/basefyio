import { createHash } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import { ArchiveError, normaliseEntryPath, validateFunctionArchive as validateAsync, validateFunctionArchiveSync as validateFunctionArchive } from './function-archive';
import { ARCHIVE_LIMITS } from './edge-functions.constants';
import { HELLO, paxRecord, tarOf, tgzOf } from './edge-functions.fakespec';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof ArchiveError) return err.code;
    throw err;
  }
  return undefined;
}

const INDEX = { name: 'index.ts', body: 'export default {};\n' };

describe('validateFunctionArchive', () => {
  it('accepts a function directory and reports files, entrypoint and sha256', () => {
    const tgz = tgzOf([{ name: './', type: '5' }, { name: './index.ts', body: 'x' }, { name: './lib/', type: '5' }, { name: './lib/a.ts', body: 'abc' }]);
    const v = validateFunctionArchive(tgz);
    expect(v.entrypoint).toBe('index.ts');
    expect(v.files).toEqual([
      { path: 'index.ts', size: 1 },
      { path: 'lib/a.ts', size: 3 },
    ]);
    expect(v.fileCount).toBe(2);
    expect(v.unpackedSize).toBe(4);
    expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(v.packedSize).toBe(tgz.length);
  });

  it('accepts index.js when there is no index.ts', () => {
    expect(validateFunctionArchive(tgzOf([{ name: 'index.js', body: 'x' }])).entrypoint).toBe('index.js');
  });

  it('refuses an archive without an entrypoint at its root', () => {
    expect(codeOf(() => validateFunctionArchive(tgzOf([{ name: 'src/index.ts', body: 'x' }])))).toBe('ARCHIVE_NO_ENTRYPOINT');
  });

  it('refuses anything that is not gzip', () => {
    expect(codeOf(() => validateFunctionArchive(tarOf([INDEX])))).toBe('ARCHIVE_NOT_GZIP');
    expect(codeOf(() => validateFunctionArchive(Buffer.from('hello world, not an archive')))).toBe('ARCHIVE_NOT_GZIP');
  });

  it('refuses corrupt gzip and a damaged tar header', () => {
    const tgz = Buffer.from(HELLO);
    tgz[tgz.length - 12] ^= 0xff;
    expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_CORRUPT');
    const tar = tarOf([INDEX]);
    tar[0] = 'X'.charCodeAt(0); // checksum no longer matches
    expect(codeOf(() => validateFunctionArchive(gzipSync(tar)))).toBe('ARCHIVE_CORRUPT');
  });

  it('refuses an empty archive', () => {
    expect(codeOf(() => validateFunctionArchive(gzipSync(Buffer.alloc(1024))))).toBe('ARCHIVE_EMPTY');
  });

  describe('path traversal', () => {
    it.each([
      ['../evil.ts'],
      ['lib/../../evil.ts'],
      ['/etc/passwd'],
      ['C:/windows/evil.ts'],
      ['lib\\..\\evil.ts'],
      ['lib//a.ts'],
      ['./lib/./a.ts'],
    ])('refuses %s', (name) => {
      expect(codeOf(() => validateFunctionArchive(tgzOf([INDEX, { name, body: 'x' }])))).toBe('ARCHIVE_PATH');
    });

    it('refuses traversal hidden in a directory entry', () => {
      expect(codeOf(() => validateFunctionArchive(tgzOf([INDEX, { name: '../', type: '5' }])))).toBe('ARCHIVE_PATH');
    });

    it('refuses traversal hidden in a PAX path record', () => {
      const pax = paxRecord('path', '../../outside.ts');
      const tgz = tgzOf([INDEX, { name: 'PaxHeader/x', type: 'x', body: pax }, { name: 'innocent.ts', body: 'x' }]);
      expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_PATH');
    });

    it('uses a PAX path when it is safe', () => {
      const long = `lib/${'a'.repeat(120)}.ts`;
      const tgz = tgzOf([INDEX, { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', long) }, { name: 'short.ts', body: 'x' }]);
      expect(validateFunctionArchive(tgz).files.map((f) => f.path)).toContain(long);
    });

    it('refuses traversal hidden in a GNU long name', () => {
      const tgz = tgzOf([INDEX, { name: '././@LongLink', type: 'L', body: '../../outside.ts\0' }, { name: 'innocent.ts', body: 'x' }]);
      expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_PATH');
    });
  });

  describe('headers that real extractors read differently (T9)', () => {
    // A PAX `size` record makes bsdtar and Python tarfile skip 0 bytes, so the 512 "data" bytes of
    // index.ts are read by them as the next header: a symlink evil -> /etc/passwd.
    const symlinkHeader = tarOf([{ name: 'evil', type: '2', linkname: '/etc/passwd' }]).subarray(0, 512);
    const smuggle = () =>
      tgzOf([{ name: 'PaxHeader/index.ts', type: 'x', body: paxRecord('size', '0') }, { name: 'index.ts', body: symlinkHeader }]);

    it('refuses a PAX size record (a symlink smuggled as file data)', () => {
      expect(codeOf(() => validateFunctionArchive(smuggle()))).toBe('ARCHIVE_UNSUPPORTED_HEADER');
    });

    it.each([['linkpath', '/etc/passwd'], ['GNU.sparse.size', '0'], ['hdrcharset', 'BINARY'], ['SCHILY.realsize', '0'], ['unknown.key', 'x']])(
      'refuses the PAX record %s',
      (key, value) => {
        const tgz = tgzOf([{ name: 'PaxHeader/index.ts', type: 'x', body: paxRecord(key, value) }, INDEX]);
        expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_UNSUPPORTED_HEADER');
      },
    );

    it('refuses a global PAX header that sets a path or a size', () => {
      for (const [key, value] of [['path', 'safe.ts'], ['size', '0']]) {
        const tgz = tgzOf([{ name: 'pax_global_header', type: 'g', body: paxRecord(key, value) }, INDEX]);
        expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_UNSUPPORTED_HEADER');
      }
    });

    it.each([
      ['GNU long name, then PAX path', 'L', 'x'],
      ['PAX path, then GNU long name', 'x', 'L'],
    ])('refuses two names for one entry (%s)', (_label, first, second) => {
      const named = (type: string, path: string) =>
        type === 'L' ? { name: '././@LongLink', type: 'L', body: `${path}\0` } : { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', path) };
      const tgz = tgzOf([INDEX, named(first, '../../evil.ts'), named(second, 'safe.ts'), { name: 'placeholder', body: 'pwn\n' }]);
      expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_UNSUPPORTED_HEADER');
    });

    it('refuses two PAX path records for one entry', () => {
      const tgz = tgzOf([
        INDEX,
        { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', '../../evil.ts') },
        { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', 'safe.ts') },
        { name: 'placeholder', body: 'x' },
      ]);
      expect(codeOf(() => validateFunctionArchive(tgz))).toBe('ARCHIVE_UNSUPPORTED_HEADER');
    });

    it('accepts the metadata records tar tools write (times, owners, macOS xattrs) and strips them from the stored archive', () => {
      const meta = ['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'LIBARCHIVE.xattr.com.apple.provenance', 'SCHILY.dev', 'SCHILY.ino', 'SCHILY.nlink']
        .map((k) => paxRecord(k, '1'))
        .join('');
      const tgz = tgzOf([{ name: 'PaxHeader/index.ts', type: 'x', body: meta }, INDEX]);
      const v = validateFunctionArchive(tgz);
      expect(v.files).toEqual([{ path: 'index.ts', size: INDEX.body.length }]);
      expect(gunzipSync(v.stored.bytes).includes(Buffer.from('LIBARCHIVE'))).toBe(false);
    });
  });

  describe('stored archive: re-packed from the validated entries only', () => {
    it('holds exactly the validated files with their bytes and no other entry', () => {
      const long = `lib/${'b'.repeat(150)}/c.ts`;
      const tgz = tgzOf([
        { name: './', type: '5' },
        { name: './index.ts', body: 'export default {};\n' },
        { name: 'g', type: 'g', body: paxRecord('comment', 'hi') },
        { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', long) },
        { name: 'short', body: 'long body' },
      ]);
      const v = validateFunctionArchive(tgz);
      const again = validateFunctionArchive(v.stored.bytes);
      expect(again.files).toEqual(v.files);
      expect(again.files.map((f) => f.path)).toEqual(['index.ts', long]);
      const tar = gunzipSync(v.stored.bytes);
      expect(tar.includes(Buffer.from('export default {};\n'))).toBe(true);
      expect(tar.includes(Buffer.from('long body'))).toBe(true);
      expect(tar.includes(Buffer.from('comment'))).toBe(false);
      expect(v.stored.size).toBe(v.stored.bytes.length);
      expect(v.stored.sha256).toBe(createHash('sha256').update(v.stored.bytes).digest('hex'));
    });

    it('keeps a path that has no ustar split (a segment over 100 bytes) through a PAX path record', () => {
      const long = `lib/${'a'.repeat(120)}.ts`;
      const tgz = tgzOf([INDEX, { name: 'PaxHeader/x', type: 'x', body: paxRecord('path', long) }, { name: 'short.ts', body: 'x' }]);
      expect(validateFunctionArchive(validateFunctionArchive(tgz).stored.bytes).files.map((f) => f.path)).toEqual(['index.ts', long]);
    });

    it('is the same bytes for the same files (re-packing is idempotent)', () => {
      const v = validateFunctionArchive(HELLO);
      expect(validateFunctionArchive(v.stored.bytes).stored.sha256).toBe(v.stored.sha256);
    });
  });

  describe('entry types', () => {
    it.each([
      ['2', 'symbolic link'],
      ['1', 'hard link'],
      ['3', 'device file'],
      ['4', 'device file'],
      ['6', 'FIFO'],
    ])('refuses type %s (%s)', (type, what) => {
      let message = '';
      try {
        validateFunctionArchive(tgzOf([INDEX, { name: 'link.ts', type, linkname: '/etc/passwd' }]));
      } catch (err) {
        expect(err).toBeInstanceOf(ArchiveError);
        expect((err as ArchiveError).code).toBe('ARCHIVE_ENTRY_TYPE');
        message = (err as Error).message;
      }
      expect(message).toContain(what);
    });
  });

  it('refuses a path twice', () => {
    expect(codeOf(() => validateFunctionArchive(tgzOf([INDEX, { name: './index.ts', body: 'y' }])))).toBe('ARCHIVE_DUPLICATE');
  });

  describe('sizes and counts', () => {
    it('refuses a packed upload over the limit (413)', () => {
      let status: number | undefined;
      try {
        validateFunctionArchive(Buffer.alloc(ARCHIVE_LIMITS.maxPackedBytes + 1, 0x1f));
      } catch (err) {
        status = (err as ArchiveError).status;
        expect((err as ArchiveError).code).toBe('ARCHIVE_TOO_LARGE');
      }
      expect(status).toBe(413);
    });

    it('refuses a decompression bomb by ratio before reading entries', () => {
      // 20 MB of zeros compress to about 20 KB: a ratio near 1000.
      const bomb = tgzOf([INDEX, { name: 'zeros.bin', body: Buffer.alloc(20 * 1024 * 1024) }]);
      expect(bomb.length).toBeLessThan(ARCHIVE_LIMITS.maxPackedBytes);
      expect(codeOf(() => validateFunctionArchive(bomb))).toBe('ARCHIVE_RATIO');
    });

    it('stops inflating at the unpacked cap (a bomb never fills memory)', () => {
      const limits = { ...ARCHIVE_LIMITS, maxUnpackedBytes: 64 * 1024, maxFiles: 4, maxRatio: 1e9 };
      const big = tgzOf([INDEX, { name: 'big.bin', body: Buffer.alloc(1024 * 1024) }]);
      let err: ArchiveError | undefined;
      try {
        validateFunctionArchive(big, limits);
      } catch (e) {
        err = e as ArchiveError;
      }
      expect(err?.code).toBe('ARCHIVE_UNPACKED_TOO_LARGE');
      expect(err?.status).toBe(413);
    });

    it('refuses more unpacked bytes than allowed even when the tar fits', () => {
      const limits = { ...ARCHIVE_LIMITS, maxUnpackedBytes: 10, maxRatio: 1e9 };
      expect(codeOf(() => validateFunctionArchive(tgzOf([INDEX, { name: 'a.txt', body: 'more than ten bytes' }]), limits))).toBe(
        'ARCHIVE_UNPACKED_TOO_LARGE',
      );
    });

    it('refuses more files than allowed', () => {
      const limits = { ...ARCHIVE_LIMITS, maxFiles: 3 };
      const entries = [INDEX, ...Array.from({ length: 3 }, (_, i) => ({ name: `f${i}.ts`, body: 'x' }))];
      expect(codeOf(() => validateFunctionArchive(tgzOf(entries), limits))).toBe('ARCHIVE_TOO_MANY_FILES');
      expect(validateFunctionArchive(tgzOf(entries.slice(0, 3)), limits).fileCount).toBe(3);
    });

    it('refuses a header that claims more data than the archive holds', () => {
      expect(codeOf(() => validateFunctionArchive(tgzOf([INDEX, { name: 'a.ts', body: 'x', size: 4096 }])))).toBe('ARCHIVE_CORRUPT');
    });
  });
});

describe('normaliseEntryPath', () => {
  it('drops ./ and trailing slashes; the root is null', () => {
    expect(normaliseEntryPath('./a/b.ts')).toBe('a/b.ts');
    expect(normaliseEntryPath('a/')).toBe('a');
    expect(normaliseEntryPath('./')).toBeNull();
  });

  it('refuses NUL bytes and over-long paths', () => {
    expect(() => normaliseEntryPath('a\0b')).toThrow(ArchiveError);
    expect(() => normaliseEntryPath('a'.repeat(300))).toThrow(ArchiveError);
  });
});

describe('validateFunctionArchive (async, R11.3)', () => {
  it('gives the same result as the synchronous form', async () => {
    const tgz = tgzOf([INDEX, { name: 'lib/a.ts', body: 'abc' }]);
    const a = await validateAsync(tgz);
    const b = validateFunctionArchive(tgz);
    expect(a.files).toEqual(b.files);
    expect(a.entrypoint).toBe(b.entrypoint);
    expect(gunzipSync(a.stored.bytes).equals(gunzipSync(b.stored.bytes))).toBe(true);
  });

  it('refuses with the same codes', async () => {
    await expect(validateAsync(Buffer.from('nope, not gzip at all'))).rejects.toMatchObject({ code: 'ARCHIVE_NOT_GZIP' });
    const limits = { ...ARCHIVE_LIMITS, maxUnpackedBytes: 64 * 1024, maxFiles: 4, maxRatio: 1e9 };
    await expect(validateAsync(tgzOf([INDEX, { name: 'big.bin', body: Buffer.alloc(1024 * 1024) }]), limits)).rejects.toMatchObject({
      code: 'ARCHIVE_UNPACKED_TOO_LARGE',
    });
    await expect(validateAsync(tgzOf([INDEX, { name: 'l', type: '2', linkname: '/etc/passwd' }]))).rejects.toMatchObject({ code: 'ARCHIVE_ENTRY_TYPE' });
  });

  it('does not block the event loop while it inflates', async () => {
    const tgz = tgzOf([INDEX, { name: 'data.bin', body: Buffer.alloc(8 * 1024 * 1024, 7) }]);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    await validateAsync(tgz, { ...ARCHIVE_LIMITS, maxRatio: 1e9 });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});
