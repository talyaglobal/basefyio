import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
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
  | 'ARCHIVE_EMPTY';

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
  /** sha256 of the packed bytes, hex. */
  sha256: string;
  packedSize: number;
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

/** PAX records: "<len> <key>=<value>\n" repeated. Only `path` matters here. */
function paxPath(data: Buffer): string | null {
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
    if (eq > 0 && record.slice(0, eq) === 'path') path = record.slice(eq + 1);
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

export function validateFunctionArchive(packed: Buffer, limits: ArchiveLimits = ARCHIVE_LIMITS): ValidatedArchive {
  if (packed.length > limits.maxPackedBytes) {
    throw new ArchiveError('ARCHIVE_TOO_LARGE', `The archive is larger than ${limits.maxPackedBytes} bytes.`);
  }
  if (packed.length < 18 || packed[0] !== 0x1f || packed[1] !== 0x8b) {
    throw new ArchiveError('ARCHIVE_NOT_GZIP', 'The upload must be a gzip-compressed tar archive (.tar.gz).');
  }

  // Tar overhead: one header block per entry plus padding, and the end-of-archive blocks.
  const maxTar = limits.maxUnpackedBytes + (limits.maxFiles * 2 + 64) * BLOCK * 2;
  let tar: Buffer;
  try {
    tar = gunzipSync(packed, { maxOutputLength: maxTar });
  } catch (err: any) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
      throw new ArchiveError('ARCHIVE_UNPACKED_TOO_LARGE', `The archive unpacks to more than ${limits.maxUnpackedBytes} bytes.`);
    }
    throw new ArchiveError('ARCHIVE_CORRUPT', 'The archive could not be decompressed.');
  }
  if (tar.length > RATIO_FLOOR_BYTES && tar.length / packed.length > limits.maxRatio) {
    throw new ArchiveError('ARCHIVE_RATIO', 'The archive compresses far more than source code does; it was refused.');
  }

  const files: ArchiveFile[] = [];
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
      if (type === 'x') nextPath = paxPath(data) ?? nextPath;
      if (type === 'L') nextPath = readString(data, 0, data.length);
      continue; // 'g' (global) carries nothing a function needs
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

  return {
    files,
    fileCount: files.length,
    unpackedSize: unpacked,
    entrypoint,
    sha256: createHash('sha256').update(packed).digest('hex'),
    packedSize: packed.length,
  };
}
