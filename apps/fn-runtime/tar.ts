// A minimal reader for the archives the control plane stores: plain ustar, regular files and directories,
// PAX `path` records. Anything else is refused. Paths are checked again here (defence in depth: the control
// plane already validated and re-packed the upload).

export interface TarFile {
  path: string;
  data: Uint8Array;
}

const BLOCK = 512;
const dec = new TextDecoder();

function str(b: Uint8Array, start: number, len: number): string {
  const s = b.subarray(start, start + len);
  const nul = s.indexOf(0);
  return dec.decode(nul === -1 ? s : s.subarray(0, nul));
}

function octal(b: Uint8Array, start: number, len: number): number {
  const t = str(b, start, len).trim();
  if (!t) return 0;
  if (!/^[0-7]+$/.test(t)) throw new Error("unreadable tar header");
  return parseInt(t, 8);
}

export function safePath(raw: string): string | null {
  if (raw.includes("\0") || raw.includes("\\") || raw.startsWith("/")) throw new Error(`unsafe path ${JSON.stringify(raw)}`);
  let p = raw;
  while (p.startsWith("./")) p = p.slice(2);
  p = p.replace(/\/+$/, "");
  if (!p || p === ".") return null;
  for (const seg of p.split("/")) {
    if (!seg || seg === "." || seg === "..") throw new Error(`unsafe path ${JSON.stringify(raw)}`);
  }
  return p;
}

export async function gunzip(bytes: Uint8Array<ArrayBuffer>, max: number): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of stream) {
    size += c.length;
    if (size > max) throw new Error("archive unpacks past the limit");
    chunks.push(c);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function readTar(tar: Uint8Array, maxFiles = 1000): TarFile[] {
  const files: TarFile[] = [];
  let off = 0;
  let nextPath: string | null = null;
  while (off + BLOCK <= tar.length) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((x) => x === 0)) break;
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 0x30);
    const start = off + BLOCK;
    if (start + size > tar.length) throw new Error("truncated tar");
    off = start + Math.ceil(size / BLOCK) * BLOCK;
    const data = tar.subarray(start, start + size);
    if (type === "x") {
      const text = dec.decode(data);
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text);
      if (m) nextPath = m[1];
      continue;
    }
    const name = str(h, 0, 100);
    const prefix = str(h, 257, 6).startsWith("ustar") ? str(h, 345, 155) : "";
    const raw = nextPath ?? (prefix ? `${prefix}/${name}` : name);
    nextPath = null;
    if (type === "5") {
      safePath(raw);
      continue;
    }
    if (type !== "0" && type !== "7") throw new Error(`unsupported tar entry type ${type}`);
    const path = safePath(raw);
    if (!path) throw new Error("file without a name");
    files.push({ path, data });
    if (files.length > maxFiles) throw new Error("too many files");
  }
  return files;
}

const enc = new TextEncoder();

function header(name: Uint8Array, prefix: Uint8Array, size: number, type: "0" | "x"): Uint8Array {
  const h = new Uint8Array(BLOCK);
  const put = (s: string, off: number) => h.set(enc.encode(s), off);
  h.set(name, 0);
  put("0000444\0", 100);
  put("0000000\0", 108);
  put("0000000\0", 116);
  put(size.toString(8).padStart(11, "0") + "\0", 124);
  put("00000000000\0", 136);
  put("        ", 148);
  put(type, 156);
  put("ustar\0", 257);
  put("00", 263);
  h.set(prefix, 345);
  let sum = 0;
  for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

/** A plain ustar archive of regular files (PAX `path` record for a long path); the reader above reads it back. */
export function writeTar(files: TarFile[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const pad = (n: number) => new Uint8Array((BLOCK - (n % BLOCK)) % BLOCK);
  files.forEach((f, i) => {
    const path = safePath(f.path);
    if (!path) throw new Error("file without a name");
    const whole = enc.encode(path);
    let name = whole;
    let prefix: Uint8Array = new Uint8Array(0);
    if (whole.length > 100) {
      let split = false;
      for (let j = path.indexOf("/"); j !== -1; j = path.indexOf("/", j + 1)) {
        const p = enc.encode(path.slice(0, j));
        const n = enc.encode(path.slice(j + 1));
        if (p.length <= 155 && n.length <= 100 && n.length > 0) {
          name = n;
          prefix = p;
          split = true;
          break;
        }
      }
      if (!split) {
        const body = ` path=${path}\n`;
        let len = enc.encode(body).length + 1;
        while (String(len).length + enc.encode(body).length !== len) len = String(len).length + enc.encode(body).length;
        const record = enc.encode(`${len}${body}`);
        parts.push(header(enc.encode("PaxHeader/entry"), new Uint8Array(0), record.length, "x"), record, pad(record.length));
        name = enc.encode(`entry-${i}`);
      }
    }
    parts.push(header(name, prefix, f.data.length, "0"), f.data, pad(f.data.length));
  });
  parts.push(new Uint8Array(BLOCK * 2));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function gzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
