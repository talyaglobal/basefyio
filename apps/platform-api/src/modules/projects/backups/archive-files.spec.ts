import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import AdmZip = require('adm-zip');
import { ArchiveTooLargeError, NotAnArchiveError, extractArchive, packDump, saveArchive } from './archive-files';

describe('project archives on disk', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'archive-files-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const write = (zip: AdmZip) => {
    const path = join(dir, 'in.zip');
    writeFileSync(path, zip.toBuffer());
    return path;
  };
  const out = () => join(dir, 'out');

  it('unpacks folders, empty files and non-ASCII names', async () => {
    const zip = new AdmZip();
    zip.addFile('database/dump.sql', Buffer.from('SELECT 1;'));
    zip.addFile('storage/fotoğraf/boş.txt', Buffer.alloc(0));
    zip.addFile('storage/empty/', Buffer.alloc(0));
    await extractArchive(write(zip), out());
    expect(readFileSync(join(out(), 'database/dump.sql'), 'utf8')).toBe('SELECT 1;');
    expect(statSync(join(out(), 'storage/fotoğraf/boş.txt')).size).toBe(0);
    expect(statSync(join(out(), 'storage/empty')).isDirectory()).toBe(true);
  });

  it('refuses by declared size and by number of entries before writing anything', async () => {
    const zip = new AdmZip();
    zip.addFile('a', Buffer.alloc(600));
    zip.addFile('b', Buffer.alloc(600));
    const path = write(zip);
    await expect(extractArchive(path, out(), { entries: 10, bytes: 1000 })).rejects.toBeInstanceOf(ArchiveTooLargeError);
    await expect(extractArchive(path, out(), { entries: 1, bytes: 1e6 })).rejects.toBeInstanceOf(ArchiveTooLargeError);
    expect(existsSync(out())).toBe(false);
  });

  it('never writes outside of the folder', async () => {
    const buf = (() => {
      const zip = new AdmZip();
      zip.addFile('aa/escaped.txt', Buffer.from('x'));
      return zip.toBuffer();
    })();
    // Same length, so the archive stays intact otherwise.
    const evil = Buffer.from(buf.toString('latin1').split('aa/escaped.txt').join('../escaped.txt'), 'latin1');
    const path = join(dir, 'evil.zip');
    writeFileSync(path, evil);
    await expect(extractArchive(path, out())).rejects.toBeInstanceOf(NotAnArchiveError);
    expect(existsSync(join(dir, 'escaped.txt'))).toBe(false);
  });

  it('tells a file that is no archive, or a damaged one, from other failures', async () => {
    const path = join(dir, 'x.zip');
    writeFileSync(path, 'nope');
    await expect(extractArchive(path, out())).rejects.toBeInstanceOf(NotAnArchiveError);
    await expect(saveArchive(Readable.from([]), path)).rejects.toBeInstanceOf(NotAnArchiveError);
    await expect(saveArchive(Readable.from([Buffer.alloc(9), Buffer.alloc(9)]), path, 10)).rejects.toBeInstanceOf(ArchiveTooLargeError);
    const failing = new Readable({ read() { this.destroy(new Error('storage down')); } });
    await expect(saveArchive(failing, path)).rejects.toThrow('storage down');
  });

  it('packs a dump that unpacks to the same bytes, and frees its disk space', async () => {
    const dump = join(dir, 'dump.sql');
    const text = 'INSERT INTO t VALUES (1);\n'.repeat(50_000);
    writeFileSync(dump, text);
    const zipPath = join(dir, 'rollback.zip');
    await packDump(dump, { formatVersion: 1, rollbackCopy: true }, zipPath);
    expect(existsSync(dump)).toBe(false);
    await extractArchive(zipPath, out());
    expect(readFileSync(join(out(), 'database/dump.sql'), 'utf8') === text).toBe(true);
    expect(JSON.parse(readFileSync(join(out(), 'manifest.json'), 'utf8'))).toEqual({ formatVersion: 1, rollbackCopy: true });
  });

  it('a dump that cannot be read is an error, not an archive without it', async () => {
    await expect(packDump(join(dir, 'missing.sql'), {}, join(dir, 'r.zip'))).rejects.toThrow();
  });
});
