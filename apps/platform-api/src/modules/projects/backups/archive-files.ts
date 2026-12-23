/**
 * Project archives on disk. Archives and the dumps in them can be larger than the API's memory, so
 * both directions work entry by entry on files and never hold an archive as a whole.
 */
import { createWriteStream } from 'fs';
import { mkdir, rm } from 'fs/promises';
import { dirname, join, resolve, sep } from 'path';
import { Transform, type Readable } from 'stream';
import { pipeline } from 'stream/promises';
import * as yauzl from 'yauzl';
import archiver = require('archiver');

export const MAX_ARCHIVE_ENTRIES = 50_000;
/** Unpacked size an archive may declare; it has to fit on the container's temporary disk. */
export const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024;

export class NotAnArchiveError extends Error {}
export class ArchiveTooLargeError extends Error {}

/** Writes an incoming archive to `path`; an empty one is no archive. */
export async function saveArchive(source: Readable, path: string, maxBytes = MAX_ARCHIVE_BYTES): Promise<void> {
  let bytes = 0;
  const counter = new Transform({
    transform(chunk, _enc, done) {
      bytes += chunk.length;
      if (bytes > maxBytes) done(new ArchiveTooLargeError('The archive is too large to import.'));
      else done(null, chunk);
    },
  });
  await pipeline(source, counter, createWriteStream(path));
  if (bytes === 0) throw new NotAnArchiveError('The archive is empty.');
}

function openZip(path: string): Promise<yauzl.ZipFile> {
  return new Promise((ok, fail) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) => (err || !zip ? fail(err) : ok(zip))),
  );
}

/** Calls `visit` for each entry, one after the other. */
function eachEntry(zip: yauzl.ZipFile, visit: (entry: yauzl.Entry) => Promise<void>): Promise<void> {
  return new Promise((ok, fail) => {
    zip.on('error', fail);
    zip.on('end', ok);
    zip.on('entry', (entry: yauzl.Entry) => {
      visit(entry).then(() => zip.readEntry(), fail);
    });
    zip.readEntry();
  });
}

/**
 * Unpacks `zipPath` into `outDir`. The declared sizes are added up first, so an archive that would
 * fill the disk is refused before anything is written; an entry that holds more than it declares
 * is an error, and so is a name that points outside of `outDir`.
 */
export async function extractArchive(
  zipPath: string,
  outDir: string,
  limits: { entries: number; bytes: number } = { entries: MAX_ARCHIVE_ENTRIES, bytes: MAX_ARCHIVE_BYTES },
): Promise<void> {
  const root = resolve(outDir);
  const read = async (visit: (zip: yauzl.ZipFile, entry: yauzl.Entry) => Promise<void>) => {
    const zip = await openZip(zipPath);
    try {
      if (zip.entryCount > limits.entries) throw new ArchiveTooLargeError('The archive is too large to import.');
      await eachEntry(zip, (entry) => visit(zip, entry));
    } finally {
      zip.close();
    }
  };
  try {
    let declared = 0;
    await read(async (_zip, entry) => {
      declared += entry.uncompressedSize;
      if (declared > limits.bytes) throw new ArchiveTooLargeError('The archive is too large to import.');
    });
    await read(async (zip, entry) => {
      const target = resolve(root, entry.fileName);
      if (target !== root && !target.startsWith(root + sep)) throw new Error('entry outside of the archive');
      if (entry.fileName.endsWith('/')) {
        await mkdir(target, { recursive: true });
        return;
      }
      await mkdir(dirname(target), { recursive: true });
      const content = await new Promise<Readable>((ok, fail) =>
        zip.openReadStream(entry, (err, stream) => (err || !stream ? fail(err) : ok(stream))),
      );
      await pipeline(content, createWriteStream(target));
    });
  } catch (err: any) {
    // The disk or the size limit is the reason, not the archive's format.
    if (err instanceof ArchiveTooLargeError || err?.code === 'ENOSPC') throw err;
    throw new NotAnArchiveError(err?.message ?? 'unreadable archive');
  }
}

/** Packs one file and a manifest into `zipPath`, then removes the file. */
export async function packDump(dumpPath: string, manifest: object, zipPath: string): Promise<void> {
  const archive = archiver('zip', { zlib: { level: 6 } });
  // A file that cannot be read is only a warning to archiver: the archive would come out without it.
  archive.on('warning', (err) => archive.destroy(err));
  const written = pipeline(archive, createWriteStream(zipPath));
  archive.file(dumpPath, { name: join('database', 'dump.sql') });
  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  archive.finalize().catch(() => undefined); // reported by the pipeline
  await written;
  await rm(dumpPath, { force: true });
}
