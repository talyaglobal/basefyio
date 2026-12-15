/**
 * Browser-side packing of a function: a plain ustar tar, gzip-compressed with CompressionStream, the form the
 * deploy route takes (regular files at the archive root, entrypoint `index.ts`). Reading goes the other way
 * with DecompressionStream and a small tar reader. Pure helpers, no DOM, so they run under Node in tests.
 */

export interface TarFile {
  path: string;
  data: Uint8Array;
}

const BLOCK = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Entry points the server accepts, in the order it prefers them. */
export const ENTRYPOINTS = ['index.ts', 'index.js', 'index.mjs', 'index.tsx', 'index.jsx'] as const;

/** Upper bound for what the browser unpacks from a stored source (the server caps a source at 50 MB). */
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;

function writeString(target: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = encoder.encode(value);
  target.set(bytes.subarray(0, length), offset);
}

function writeOctal(target: Uint8Array, offset: number, length: number, value: number): void {
  // Numeric fields are octal, NUL-terminated, zero-padded to the field width.
  writeString(target, offset, length, value.toString(8).padStart(length - 1, '0'));
}

/** Split a path into ustar `name` (<= 100 bytes) and `prefix` (<= 155 bytes), or null when it does not fit. */
function splitUstarPath(path: string): { name: string; prefix: string } | null {
  if (encoder.encode(path).length <= 100) return { name: path, prefix: '' };
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (name && encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100) return { name, prefix };
  }
  return null;
}

/** A path the server will accept: relative, no `..`, no backslashes, no empty segments. */
export function isSafeArchivePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** Build an uncompressed ustar archive of regular files (mode 0644, no metadata). */
export function buildTar(files: TarFile[], mtime = 0): Uint8Array {
  const parts: Uint8Array[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!isSafeArchivePath(file.path)) throw new Error(`Unsafe path in archive: ${JSON.stringify(file.path)}`);
    if (seen.has(file.path)) throw new Error(`Duplicate path in archive: ${file.path}`);
    seen.add(file.path);
    const split = splitUstarPath(file.path);
    if (!split) throw new Error(`Path is too long for the archive: ${file.path}`);
    const header = new Uint8Array(BLOCK);
    writeString(header, 0, 100, split.name);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, file.data.length);
    writeOctal(header, 136, 12, mtime);
    header.fill(0x20, 148, 156); // checksum field counts as spaces while summing
    header[156] = 0x30; // '0' = regular file
    writeString(header, 257, 6, 'ustar');
    writeString(header, 263, 2, '00');
    writeString(header, 345, 155, split.prefix);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += header[i];
    writeString(header, 148, 7, sum.toString(8).padStart(6, '0') + '\0');
    header[155] = 0x20;
    parts.push(header, file.data);
    const pad = (BLOCK - (file.data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(new Uint8Array(pad));
  }
  parts.push(new Uint8Array(BLOCK * 2)); // end-of-archive marker
  return concat(parts);
}

function readString(block: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && block[end] !== 0) end++;
  return decoder.decode(block.subarray(offset, end));
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < BLOCK; i++) if (block[i] !== 0) return false;
  return true;
}

/** Read the regular files of an uncompressed tar. Directories and other entry types are skipped. */
export function parseTar(tar: Uint8Array): TarFile[] {
  const files: TarFile[] = [];
  let offset = 0;
  let total = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const size = parseInt(readString(header, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('The archive is corrupt (bad entry size).');
    const type = String.fromCharCode(header[156] || 0x30);
    const start = offset + BLOCK;
    if (start + size > tar.length) throw new Error('The archive is truncated.');
    total += size;
    if (total > MAX_UNPACKED_BYTES) throw new Error('The archive is too large to open in the browser.');
    if (type === '0' || type === '\0') {
      const path = (prefix ? `${prefix}/` : '') + name;
      files.push({ path: path.replace(/^\.\//, ''), data: tar.slice(start, start + size) });
    }
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function pipeThrough(data: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  // Errors surface on the readable side; the write promises only need to not go unhandled.
  void writer.write(data as unknown as BufferSource).catch(() => {});
  void writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Error('The archive is too large to open in the browser.');
    }
    chunks.push(value);
  }
  return concat(chunks);
}

export function gzip(data: Uint8Array): Promise<Uint8Array> {
  return pipeThrough(data, new CompressionStream('gzip'), Number.MAX_SAFE_INTEGER);
}

export function gunzip(data: Uint8Array): Promise<Uint8Array> {
  return pipeThrough(data, new DecompressionStream('gzip'), MAX_UNPACKED_BYTES + 1024 * 1024);
}

/** Files -> `.tar.gz` bytes, ready to POST with `Content-Type: application/gzip`. */
export async function packTarGz(files: TarFile[]): Promise<Uint8Array> {
  return gzip(buildTar(files));
}

/** `.tar.gz` bytes -> the regular files inside. */
export async function unpackTarGz(archive: Uint8Array): Promise<TarFile[]> {
  return parseTar(await gunzip(archive));
}

/** The entrypoint file of an unpacked source: `index.ts` first, then the other accepted names. */
export function findEntrypoint(files: TarFile[]): TarFile | null {
  for (const name of ENTRYPOINTS) {
    const hit = files.find((f) => f.path === name);
    if (hit) return hit;
  }
  return null;
}

export function bytesToText(data: Uint8Array): string {
  return decoder.decode(data);
}

export function textToBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

/**
 * Pack the edited entrypoint together with the other files of the version that was opened, so an edit of
 * `index.ts` never drops a helper module the function imports. `entry` is the file name being replaced.
 */
export async function packWithEntry(entry: string, source: string, others: TarFile[]): Promise<Uint8Array> {
  const rest = others.filter((f) => f.path !== entry);
  return packTarGz([{ path: entry, data: textToBytes(source) }, ...rest]);
}
