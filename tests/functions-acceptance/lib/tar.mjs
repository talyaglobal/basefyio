// Minimal ustar writer + gzip, no dependencies. `entries` may contain raw/malicious shapes on purpose
// (type '2' symlink, '..' paths, duplicates) so the archive attack set can be produced.
import { gzipSync } from 'node:zlib';

function octal(n, len) {
  return n.toString(8).padStart(len - 1, '0') + '\0';
}
function header({ path, size = 0, type = '0', linkname = '', mode = 0o644 }) {
  const b = Buffer.alloc(512, 0);
  b.write(path, 0, 100, 'utf8');
  b.write(octal(mode, 8), 100);
  b.write(octal(0, 8), 108);
  b.write(octal(0, 8), 116);
  b.write(octal(size, 12), 124);
  b.write(octal(Math.floor(Date.now() / 1000), 12), 136);
  b.write('        ', 148); // checksum placeholder
  b.write(type, 156);
  b.write(linkname, 157, 100, 'utf8');
  b.write('ustar\0', 257);
  b.write('00', 263);
  let sum = 0;
  for (const v of b) sum += v;
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return b;
}

/** entries: [{ path, data?: string|Buffer, type?, linkname? }] */
export function tar(entries) {
  const parts = [];
  for (const e of entries) {
    const data = e.data == null ? Buffer.alloc(0) : Buffer.from(e.data);
    const type = e.type ?? (e.path.endsWith('/') ? '5' : '0');
    parts.push(header({ path: e.path, size: type === '0' ? data.length : 0, type, linkname: e.linkname ?? '' }));
    if (type === '0' && data.length) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad, 0));
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

export const targz = (entries) => gzipSync(tar(entries));
