import { createHash } from 'crypto';
import { gunzip, gunzipSync, gzip, gzipSync } from 'zlib';
import { promisify } from 'util';

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);
import { ARCHIVE_LIMITS, ENTRYPOINTS } from './edge-functions.constants';

/**
 * Validation of an uploaded function: a gzip-compressed tar of the function's directory
 * (`basefyio/functions/<name>/`, entrypoint `index.ts`).
 *
 * The archive is read here and never extracted to disk. Refused: anything that is not a
 * regular file or a directory (symlinks, hard links, devices, FIFOs), absolute paths,
 * `..` segments, backslashes, duplicate paths, more than 1,000 files, more than 50 MB
 * unpacked, an unpacked / packed ratio above 200 (a bomb, not source code) and a
 * packed size above 10 MB. Inflation is bounded by `maxOutputLength`, so a bomb
 * stops at the cap instead of filling memory.
 *
 * Header records that change how an extractor reads the stream (a PAX `size`, `linkpath`, sparse or
 * charset record, any unknown key, a global `path`, or two names for one entry) are refused: bsdtar,
 * GNU tar and Python's tarfile honour them, and an archive they read differently could carry a symlink
 * or a `..` path past this check (T9). On top of that the stored artefact is never the upload: it is
 * re-packed from the entries accepted here (plain ustar, files only, mode 0644, no metadata), so what
 * Stage 2 unpacks is exactly what was validated.
 */

export type ArchiveErrorCode =
  | 'ARCHIVE_TOO_LARGE'
  | 'ARCHIVE_UNPACKED_TOO_LARGE'
  | 'ARCHIVE_RATIO'
  | 'ARCHIVE_NOT_GZIP'
  | 'ARCHIVE_CORRUPT'
  | 'ARCHIVE_TOO_MANY_FILES'
  | 'ARCHIVE_ENTRY_TYPE'
  | 'ARCHIVE_PATH'
  | 'ARCHIVE_DUPLICATE'
  | 'ARCHIVE_NO_ENTRYPOINT'
  | 'ARCHIVE_EMPTY'
  | 'ARCHIVE_UNSUPPORTED_HEADER';

export class ArchiveError extends Error {
  constructor(
    readonly code: ArchiveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveError';
  }

  /** 413 for the size limits, 400 for everything else. */
  get status(): 400 | 413 {
    return this.code === 'ARCHIVE_TOO_LARGE' || this.code === 'ARCHIVE_UNPACKED_TOO_LARGE' ? 413 : 400;
  }
}

export interface ArchiveFile {
  path: string;
  size: number;
}

export interface ValidatedArchive {
  files: ArchiveFile[];
  fileCount: number;
  unpackedSize: number;
  entrypoint: string;
  /** sha256 of the uploaded bytes, hex. */
  sha256: string;
  packedSize: number;
  /** The archive to store: re-packed from the validated files only. Its sha256 and size describe the artefact. */
  stored: { bytes: Buffer; sha256: string; size: number };
}

export type ArchiveLimits = {
  maxPackedBytes: number;
  maxUnpackedBytes: number;
  maxFiles: number;
  maxRatio: number;
  maxPathLength: number;
};

const BLOCK = 512;
/** Below this the ratio check does not apply: a tiny tar is mostly zero padding. */
const RATIO_FLOOR_BYTES = 1024 * 1024;

function readString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString('utf8');
}

function readOctal(buf: Buffer, start: number, length: number): number {
  const first = buf[start];
  // Base-256 (GNU) sizes are for entries above 8 GB: far past any limit here.
  if (first & 0x80) throw new ArchiveError('ARCHIVE_UNPACKED_TOO_LARGE', 'An entry in the archive is too large.');
  const text = readString(buf, start, length).trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive has an unreadable header.');
  return parseInt(text, 8);
}

function checksumOk(header: Buffer): boolean {
  const stored = readString(header, 148, 8).trim();
  if (!/^[0-7]+$/.test(stored)) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum === parseInt(stored, 8);
}

/**
 * PAX keys that only carry metadata the re-packed archive drops anyway. Every other key (`size`,
 * `linkpath`, `GNU.sparse.*`, `hdrcharset`, `SCHILY.realsize`, unknown ones) can change how an
 * extractor reads the entry or the stream, so it is refused.
 */
const PAX_METADATA_KEYS = new Set(['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment', 'charset', 'LIBARCHIVE.creationtime', 'SCHILY.dev', 'SCHILY.ino', 'SCHILY.nlink', 'SCHILY.fflags']);
const PAX_METADATA_PREFIXES = ['LIBARCHIVE.xattr.', 'SCHILY.xattr.'];

function unsupported(message: string): ArchiveError {
  return new ArchiveError('ARCHIVE_UNSUPPORTED_HEADER', message);
}

/**
 * PAX records: "<len> <key>=<value>\n" repeated. Returns the `path` record (null without one); refuses
 * a key outside the metadata allowlist, and `path` in a global header or twice in one header.
 */
function paxPath(data: Buffer, global: boolean): string | null {
  let offset = 0;
  let path: string | null = null;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const len = parseInt(data.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= 0 || offset + len > data.length) {
      throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive has an unreadable extended header.');
    }
    const record = data.subarray(space + 1, offset + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq <= 0) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive has an unreadable extended header.');
    const key = record.slice(0, eq);
    if (key === 'path' && !global) {
      if (path !== null) throw unsupported('The archive gives one entry two names; it was refused.');
      path = record.slice(eq + 1);
    } else if (!PAX_METADATA_KEYS.has(key) && !PAX_METADATA_PREFIXES.some((p) => key.startsWith(p))) {
      throw unsupported(`The archive uses the extended header record ${JSON.stringify(key.slice(0, 64))}, which is not supported. Pack it with a plain tar.`);
    }
    offset += len;
  }
  return path;
}

/**
 * The entry's path, normalised, or an ArchiveError. A leading `./` is dropped (what `tar -C dir .`
 * writes); `null` means the archive root itself.
 */
export function normaliseEntryPath(raw: string, maxLength: number = ARCHIVE_LIMITS.maxPathLength): string | null {
  if (raw.includes('\0') || raw.includes('\\')) {
    throw new ArchiveError('ARCHIVE_PATH', `The archive contains an invalid path: ${JSON.stringify(raw)}`);
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new ArchiveError('ARCHIVE_PATH', `The archive contains an absolute path: ${JSON.stringify(raw)}`);
  }
  let path = raw;
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/\/+$/, '');
  if (path === '' || path === '.') return null;
  const segments = path.split('/');
  for (const s of segments) {
    if (s === '..') throw new ArchiveError('ARCHIVE_PATH', `The archive contains a path outside its root: ${JSON.stringify(raw)}`);
    if (s === '' || s === '.') throw new ArchiveError('ARCHIVE_PATH', `The archive contains an invalid path: ${JSON.stringify(raw)}`);
  }
  if (path.length > maxLength) {
    throw new ArchiveError('ARCHIVE_PATH', `A path in the archive is longer than ${maxLength} characters.`);
  }
  return path;
}

function checkPacked(packed: Buffer, limits: ArchiveLimits): number {
  if (packed.length > limits.maxPackedBytes) {
    throw new ArchiveError('ARCHIVE_TOO_LARGE', `The archive is larger than ${limits.maxPackedBytes} bytes.`);
  }
  if (packed.length < 18 || packed[0] !== 0x1f || packed[1] !== 0x8b) {
    throw new ArchiveError('ARCHIVE_NOT_GZIP', 'The upload must be a gzip-compressed tar archive (.tar.gz).');
  }
  // Tar overhead: one header block per entry plus padding, and the end-of-archive blocks.
  return limits.maxUnpackedBytes + (limits.maxFiles * 2 + 64) * BLOCK * 2;
}

function inflateError(err: any, limits: ArchiveLimits): ArchiveError {
  if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
    return new ArchiveError('ARCHIVE_UNPACKED_TOO_LARGE', `The archive unpacks to more than ${limits.maxUnpackedBytes} bytes.`);
  }
  return new ArchiveError('ARCHIVE_CORRUPT', 'The archive could not be decompressed.');
}

/**
 * Validate an upload without blocking the event loop: inflating and re-packing run on libuv's thread
 * pool (R11.3). The rules are exactly those of validateFunctionArchiveSync.
 */
export async function validateFunctionArchive(packed: Buffer, limits: ArchiveLimits = ARCHIVE_LIMITS): Promise<ValidatedArchive> {
  const maxTar = checkPacked(packed, limits);
  let tar: Buffer;
  try {
    tar = await gunzipAsync(packed, { maxOutputLength: maxTar });
  } catch (err: any) {
    throw inflateError(err, limits);
  }
  const parsed = parseTar(tar, packed, limits);
  const stored = await gzipAsync(repackTar(parsed.files, parsed.contents));
  return result(parsed, packed, stored);
}

/** The same validation in one synchronous step; for tests and small inputs only. */
export function validateFunctionArchiveSync(packed: Buffer, limits: ArchiveLimits = ARCHIVE_LIMITS): ValidatedArchive {
  const maxTar = checkPacked(packed, limits);
  let tar: Buffer;
  try {
    tar = gunzipSync(packed, { maxOutputLength: maxTar });
  } catch (err: any) {
    throw inflateError(err, limits);
  }
  const parsed = parseTar(tar, packed, limits);
  return result(parsed, packed, gzipSync(repackTar(parsed.files, parsed.contents)));
}

interface ParsedTar {
  files: ArchiveFile[];
  contents: Buffer[];
  unpacked: number;
  entrypoint: string;
}

function result(parsed: ParsedTar, packed: Buffer, stored: Buffer): ValidatedArchive {
  return {
    files: parsed.files,
    fileCount: parsed.files.length,
    unpackedSize: parsed.unpacked,
    entrypoint: parsed.entrypoint,
    sha256: createHash('sha256').update(packed).digest('hex'),
    packedSize: packed.length,
    stored: { bytes: stored, sha256: createHash('sha256').update(stored).digest('hex'), size: stored.length },
  };
}

function parseTar(tar: Buffer, packed: Buffer, limits: ArchiveLimits): ParsedTar {
  if (tar.length > RATIO_FLOOR_BYTES && tar.length / packed.length > limits.maxRatio) {
    throw new ArchiveError('ARCHIVE_RATIO', 'The archive compresses far more than source code does; it was refused.');
  }

  const files: ArchiveFile[] = [];
  const contents: Buffer[] = [];
  const seen = new Set<string>();
  let unpacked = 0;
  let entries = 0;
  let offset = 0;
  let nextPath: string | null = null;
  let ended = false;

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) {
      ended = true;
      break;
    }
    if (!checksumOk(header)) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive has a damaged header.');
    if (++entries > limits.maxFiles * 4 + 16) {
      throw new ArchiveError('ARCHIVE_TOO_MANY_FILES', `The archive holds more than ${limits.maxFiles} files.`);
    }

    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive ends in the middle of a file.');
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x' || type === 'g' || type === 'L') {
      if (size > 64 * 1024) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive has an oversized extended header.');
      const data = tar.subarray(dataStart, dataEnd);
      // One name per entry: extractors disagree on which of two wins (GNU 'L' versus PAX 'path').
      const name = type === 'L' ? readString(data, 0, data.length) : paxPath(data, type === 'g');
      if (name !== null) {
        if (nextPath !== null) throw unsupported('The archive gives one entry two names; it was refused.');
        nextPath = name;
      }
      continue; // the rest of an 'x' or 'g' header is metadata the stored archive drops
    }

    const ustar = readString(header, 257, 6).startsWith('ustar');
    const name = readString(header, 0, 100);
    const prefix = ustar ? readString(header, 345, 155) : '';
    const rawPath = nextPath ?? (prefix ? `${prefix}/${name}` : name);
    nextPath = null;

    if (type === '5') {
      normaliseEntryPath(rawPath, limits.maxPathLength);
      continue;
    }
    if (type !== '0' && type !== '7') {
      const what =
        type === '2' ? 'a symbolic link' : type === '1' ? 'a hard link' : type === '3' || type === '4' ? 'a device file' : type === '6' ? 'a FIFO' : `an entry of type '${type}'`;
      throw new ArchiveError('ARCHIVE_ENTRY_TYPE', `The archive contains ${what} (${JSON.stringify(rawPath)}); only files and directories are allowed.`);
    }
    const path = normaliseEntryPath(rawPath, limits.maxPathLength);
    if (path === null) throw new ArchiveError('ARCHIVE_PATH', 'The archive contains a file without a name.');
    if (seen.has(path)) throw new ArchiveError('ARCHIVE_DUPLICATE', `The archive contains ${JSON.stringify(path)} twice.`);
    seen.add(path);
    files.push({ path, size });
    contents.push(tar.subarray(dataStart, dataEnd));
    if (files.length > limits.maxFiles) {
      throw new ArchiveError('ARCHIVE_TOO_MANY_FILES', `The archive holds more than ${limits.maxFiles} files.`);
    }
    unpacked += size;
    if (unpacked > limits.maxUnpackedBytes) {
      throw new ArchiveError('ARCHIVE_UNPACKED_TOO_LARGE', `The archive unpacks to more than ${limits.maxUnpackedBytes} bytes.`);
    }
  }
  if (!ended && offset < tar.length) throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive is truncated.');
  if (files.length === 0) throw new ArchiveError('ARCHIVE_EMPTY', 'The archive contains no files.');

  const entrypoint = ENTRYPOINTS.find((e) => seen.has(e));
  if (!entrypoint) {
    throw new ArchiveError('ARCHIVE_NO_ENTRYPOINT', `The archive needs an entrypoint at its root: ${ENTRYPOINTS[0]}.`);
  }

  return { files, contents, unpacked, entrypoint };
}


/**
 * A plain tar (not yet compressed) of files given as a path and its bytes: how a deploy that arrives as a file
 * list (the MCP deploy tool) becomes an upload. Every path goes through normaliseEntryPath, so an absolute path, a
 * `..` segment, a backslash or a NUL is refused here exactly as in an uploaded archive, and so is a path given twice.
 * The caller gzips the result and hands it to the ordinary deploy, which validates it again like any upload.
 */
export function packFunctionFiles(files: Array<{ path: string; content: Buffer }>, limits: ArchiveLimits = ARCHIVE_LIMITS): Buffer {
  if (files.length === 0) throw new ArchiveError('ARCHIVE_EMPTY', 'The function has no files.');
  if (files.length > limits.maxFiles) {
    throw new ArchiveError('ARCHIVE_TOO_MANY_FILES', `A function holds at most ${limits.maxFiles} files.`);
  }
  const list: ArchiveFile[] = [];
  const contents: Buffer[] = [];
  const seen = new Set<string>();
  let unpacked = 0;
  for (const f of files) {
    const path = normaliseEntryPath(String(f.path ?? ''), limits.maxPathLength);
    if (path === null) throw new ArchiveError('ARCHIVE_PATH', 'Every file needs a path, such as "index.ts".');
    if (seen.has(path)) throw new ArchiveError('ARCHIVE_DUPLICATE', `${JSON.stringify(path)} is given twice.`);
    seen.add(path);
    unpacked += f.content.length;
    if (unpacked > limits.maxUnpackedBytes) {
      throw new ArchiveError('ARCHIVE_UNPACKED_TOO_LARGE', `The files add up to more than ${limits.maxUnpackedBytes} bytes.`);
    }
    list.push({ path, size: f.content.length });
    contents.push(f.content);
  }
  return repackTar(list, contents);
}

// ── canonical re-pack ─────────────────────────────────────────────────────────

function writeHeader(name: Buffer, prefix: Buffer, size: number, type: '0' | 'x'): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  name.copy(h, 0);
  h.write('0000644\0', 100, 'ascii');
  h.write('0000000\0', 108, 'ascii');
  h.write('0000000\0', 116, 'ascii');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  h.write('00000000000\0', 136, 'ascii');
  h.write('        ', 148, 'ascii');
  h.write(type, 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  prefix.copy(h, 345);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

function padded(data: Buffer): Buffer[] {
  const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
  return pad ? [data, Buffer.alloc(pad, 0)] : [data];
}

/** ustar name / prefix for a path, or null when it needs a PAX path record. */
function splitUstar(path: string): { name: Buffer; prefix: Buffer } | null {
  const whole = Buffer.from(path, 'utf8');
  if (whole.length <= 100) return { name: whole, prefix: Buffer.alloc(0) };
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
    const prefix = Buffer.from(path.slice(0, i), 'utf8');
    const name = Buffer.from(path.slice(i + 1), 'utf8');
    if (prefix.length <= 155 && name.length <= 100 && name.length > 0) return { name, prefix };
  }
  return null;
}

/**
 * A plain tar.gz holding only the validated files, in upload order, with fixed mode, owner and
 * time. Directories are implied by the paths; nothing else (links, metadata, xattrs) is written.
 */
function repackTar(files: ArchiveFile[], contents: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  files.forEach((f, i) => {
    let split = splitUstar(f.path);
    if (!split) {
      const body = ` path=${f.path}\n`;
      let len = Buffer.byteLength(body) + 1;
      while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
      const record = Buffer.from(`${len}${body}`, 'utf8');
      parts.push(writeHeader(Buffer.from('PaxHeader/entry'), Buffer.alloc(0), record.length, 'x'), ...padded(record));
      split = { name: Buffer.from(`entry-${i}`), prefix: Buffer.alloc(0) };
    }
    parts.push(writeHeader(split.name, split.prefix, f.size, '0'), ...padded(contents[i]));
  });
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(parts);
}
