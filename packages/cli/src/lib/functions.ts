import fs from 'fs';
import path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { parse as parseDotenv } from 'dotenv';

/** Same rules as the server (apps/platform-api edge-functions.constants.ts). */
export const FUNCTION_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const RESERVED_FUNCTION_SLUGS: ReadonlySet<string> = new Set(['capability', 'secrets', 'versions', 'v1']);
export const AUTH_MODES = ['key', 'user', 'public'] as const;
export type FunctionAuthMode = (typeof AUTH_MODES)[number];
export const ENTRYPOINTS = ['index.ts', 'index.js', 'index.mjs', 'index.tsx', 'index.jsx'] as const;
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const RESERVED_SECRET_PREFIXES = ['BASEFYIO_', 'BF_', 'SUPABASE_', 'DENO_'] as const;
export const PACK_LIMITS = {
  maxPackedBytes: 10 * 1024 * 1024,
  maxUnpackedBytes: 50 * 1024 * 1024,
  maxFiles: 1000,
  maxPathLength: 255,
} as const;

export function validateFunctionName(name: string): string | null {
  if (!FUNCTION_SLUG_RE.test(name)) {
    return 'A function name is 1 to 63 characters: lower-case letters, digits, "-" and "_", starting with a letter or digit.';
  }
  if (RESERVED_FUNCTION_SLUGS.has(name)) return `"${name}" is reserved; pick another name.`;
  return null;
}

export const SCAFFOLD = `// Handler for a basefyio Function. Deploy with:  basefyio functions deploy
export default {
  async fetch(req: Request, env: Record<string, string>): Promise<Response> {
    const { name = 'world' } = await req.json().catch(() => ({}));
    return Response.json({ message: \`Hello, \${name}!\` });
  },
};
`;

// ── tar writer ────────────────────────────────────────────────────────────

export class PackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PackError';
  }
}

export interface PackFile {
  path: string; // posix, relative to the function directory
  data: Buffer;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

function putString(block: Buffer, value: string, offset: number, length: number): void {
  block.write(value, offset, length, 'utf8');
}

/** Split a path into ustar `prefix` and `name` (100 bytes each at most, prefix 155). */
export function splitTarPath(p: string): { prefix: string; name: string } {
  if (Buffer.byteLength(p) <= 100) return { prefix: '', name: p };
  const parts = p.split('/');
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join('/');
    const name = parts.slice(i).join('/');
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { prefix, name };
  }
  throw new PackError(`The path is too long for a tar archive: ${p}`);
}

function header(file: PackFile): Buffer {
  const block = Buffer.alloc(512);
  const { prefix, name } = splitTarPath(file.path);
  putString(block, name, 0, 100);
  putString(block, '0000644\0', 100, 8); // mode: plain file
  putString(block, '0000000\0', 108, 8); // uid
  putString(block, '0000000\0', 116, 8); // gid
  putString(block, octal(file.data.length, 12), 124, 12);
  putString(block, octal(0, 12), 136, 12); // mtime: fixed, so the same source packs to the same bytes
  block.fill(0x20, 148, 156); // checksum field counts as spaces
  block[156] = 0x30; // regular file
  putString(block, 'ustar\0', 257, 6);
  putString(block, '00', 263, 2);
  putString(block, prefix, 345, 155);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += block[i];
  putString(block, sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return block;
}

/** A plain ustar archive of regular files: no directories, links, PAX records or metadata. */
export function tarFiles(files: PackFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(header(f), f.data);
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024)); // end of archive
  return Buffer.concat(parts);
}

// ── packing a directory ───────────────────────────────────────────────────

const SKIP_DIRS = new Set(['node_modules', '.git']);
const SKIP_FILES = new Set(['.DS_Store']);

export interface PackResult {
  archive: Buffer;
  files: string[];
  entrypoint: string;
  unpackedSize: number;
  /** Things left out on purpose (e.g. `.env` files), for the caller to mention. */
  skipped: string[];
  warnings: string[];
}

/** Archive prefix of the shared code (`functions/_shared`); the build places it in `../_shared/` of the function. */
export const SHARED_DIR = '_shared';
export const SHARED_ARCHIVE_PREFIX = '_bf_shared/';

async function collect(root: string, rel: string, out: PackFile[], skipped: string[]): Promise<void> {
  const entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) {
      throw new PackError(`${relPath} is a symbolic link. Functions cannot contain links: replace it with the real file.`);
    }
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      await collect(root, relPath, out, skipped);
    } else if (e.isFile()) {
      if (SKIP_FILES.has(e.name) || e.name.startsWith('._')) continue; // ._x: what macOS leaves beside x on a non-Mac disk
      if (e.name === '.env' || e.name.startsWith('.env.')) {
        skipped.push(relPath); // never upload local secrets; use `functions secrets`
        continue;
      }
      if (relPath.length > PACK_LIMITS.maxPathLength) throw new PackError(`The path is too long: ${relPath}`);
      out.push({ path: relPath, data: await fs.promises.readFile(path.join(root, relPath)) });
    }
    // sockets, FIFOs and devices are ignored
  }
}

/** The `_shared` directory beside a function directory (`functions/_shared`), when there is one. */
export async function findSharedDir(functionDir: string): Promise<string | null> {
  const shared = path.join(path.dirname(path.resolve(functionDir)), SHARED_DIR);
  const st = await fs.promises.lstat(shared).catch(() => null);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new PackError(`${shared} is a symbolic link. Functions cannot contain links: replace it with the real directory.`);
  return st.isDirectory() ? shared : null;
}

/** Relative imports in a file that leave the function directory for somewhere other than ../_shared/. */
export function outsideImports(code: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.\/[^'"]*)['"]/g;
  for (const m of code.matchAll(re)) if (!m[1].startsWith(`../${SHARED_DIR}/`)) out.push(m[1]);
  return out;
}

/**
 * Pack a function directory (entrypoint at its root) into a .tar.gz the server accepts. `sharedDir`, when given, is
 * packed under `_bf_shared/` so `import ... from "../_shared/x.ts"` works after the deploy; it counts in the limits.
 */
export async function packFunctionDir(dir: string, opts: { sharedDir?: string | null } = {}): Promise<PackResult> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(dir);
  } catch {
    throw new PackError(`Directory not found: ${dir}`);
  }
  if (stat.isSymbolicLink()) throw new PackError(`${dir} is a symbolic link; point --dir at the real directory.`);
  if (!stat.isDirectory()) throw new PackError(`${dir} is not a directory.`);

  const files: PackFile[] = [];
  const skipped: string[] = [];
  await collect(dir, '', files, skipped);
  if (files.length === 0) throw new PackError(`${dir} has no files to deploy.`);
  const entrypoint = ENTRYPOINTS.find((e) => files.some((f) => f.path === e));
  if (!entrypoint) {
    throw new PackError(`${dir} needs an entrypoint at its root: ${ENTRYPOINTS[0]} (or ${ENTRYPOINTS.slice(1).join(', ')}).`);
  }
  const own = files.length;
  if (files.some((f) => f.path.startsWith('_bf_'))) throw new PackError('Names starting with _bf_ are reserved for the build; rename the file or folder.');
  if (opts.sharedDir) {
    const shared: PackFile[] = [];
    const sharedSkipped: string[] = [];
    await collect(opts.sharedDir, '', shared, sharedSkipped);
    skipped.push(...sharedSkipped.map((p) => `${SHARED_DIR}/${p}`));
    for (const f of shared) {
      const p = SHARED_ARCHIVE_PREFIX + f.path;
      if (p.length > PACK_LIMITS.maxPathLength) throw new PackError(`The path is too long: ${SHARED_DIR}/${f.path}`);
      files.push({ path: p, data: f.data });
    }
  }
  if (files.length > PACK_LIMITS.maxFiles) {
    throw new PackError(`${files.length} files is more than the limit of ${PACK_LIMITS.maxFiles}.`);
  }
  const unpackedSize = files.reduce((n, f) => n + f.data.length, 0);
  if (unpackedSize > PACK_LIMITS.maxUnpackedBytes) {
    throw new PackError(`The files add up to ${unpackedSize} bytes; the limit is ${PACK_LIMITS.maxUnpackedBytes}.`);
  }
  const archive = gzipSync(tarFiles(files));
  if (archive.length > PACK_LIMITS.maxPackedBytes) {
    throw new PackError(`The packed archive is ${archive.length} bytes; the limit is ${PACK_LIMITS.maxPackedBytes}.`);
  }
  const warnings: string[] = [];
  for (const f of files.slice(0, own)) {
    if (!/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f.path) || f.path.includes('/')) continue;
    const bad = outsideImports(f.data.toString('utf8'));
    if (bad.length) {
      warnings.push(
        `${f.path} imports ${bad.map((b) => JSON.stringify(b)).join(', ')} from outside the function directory; only the function's files and ../${SHARED_DIR}/ are uploaded.`,
      );
    }
    if (!opts.sharedDir && /['"]\.\.\/_shared\//.test(f.data.toString('utf8'))) {
      warnings.push(`${f.path} imports ../${SHARED_DIR}/, but there is no ${SHARED_DIR} directory beside the function.`);
    }
  }
  return { archive, files: files.map((f) => f.path), entrypoint, unpackedSize, skipped, warnings };
}

// ── supabase/config.toml ──────────────────────────────────────────────────

/**
 * Read `verify_jwt` per function from a Supabase `config.toml` (`[functions.<name>]` tables).
 * Only that one key is read; the file is otherwise ignored.
 */
export function parseVerifyJwt(toml: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  let current: string | null = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const table = /^\[\s*functions\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]$/.exec(line);
    if (table) {
      current = table[1] ?? table[2] ?? table[3];
      continue;
    }
    if (line.startsWith('[')) {
      current = null;
      continue;
    }
    const kv = /^verify_jwt\s*=\s*(true|false)\s*$/.exec(line);
    if (kv && current) out[current] = kv[1] === 'true';
  }
  return out;
}

/** The `supabase/config.toml` of a `supabase/functions/<name>` directory, when it has one. */
export async function findSupabaseConfig(functionDir: string): Promise<string | null> {
  const resolved = path.resolve(functionDir);
  const functionsDir = path.dirname(resolved);
  if (path.basename(functionsDir) !== 'functions') return null;
  const supabaseDir = path.dirname(functionsDir);
  if (path.basename(supabaseDir) !== 'supabase') return null;
  const file = path.join(supabaseDir, 'config.toml');
  try {
    return await fs.promises.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

export interface AuthChoice {
  authMode?: FunctionAuthMode;
  /** Where the choice came from, for the log line. */
  source?: 'flag' | 'no-verify-jwt' | 'config.toml';
}

/** `--auth` wins, then `--no-verify-jwt`, then the function's `verify_jwt = false` in config.toml. */
export function chooseAuthMode(input: { auth?: string; verifyJwt?: boolean; configVerifyJwt?: boolean }): AuthChoice {
  if (input.auth !== undefined) {
    if (!(AUTH_MODES as readonly string[]).includes(input.auth)) {
      throw new PackError(`--auth must be one of ${AUTH_MODES.join(', ')} (got "${input.auth}").`);
    }
    return { authMode: input.auth as FunctionAuthMode, source: 'flag' };
  }
  if (input.verifyJwt === false) return { authMode: 'public', source: 'no-verify-jwt' };
  if (input.configVerifyJwt === false) return { authMode: 'public', source: 'config.toml' };
  return {};
}

/**
 * Where a function's code lives. An explicit `--dir` may be the function directory itself or a
 * `functions` directory that holds `<name>/`. Without `--dir`: `basefyio/functions/<name>`, then
 * `supabase/functions/<name>`.
 */
export async function resolveFunctionDir(input: { cwd: string; name?: string; dir?: string }): Promise<{ dir: string; name: string }> {
  const isDir = async (p: string) => (await fs.promises.stat(p).catch(() => null))?.isDirectory() === true;
  const hasEntry = async (p: string) => {
    for (const e of ENTRYPOINTS) if (await fs.promises.stat(path.join(p, e)).catch(() => null)) return true;
    return false;
  };
  if (input.dir) {
    const dir = path.resolve(input.cwd, input.dir);
    if (input.name && !(await hasEntry(dir)) && (await isDir(path.join(dir, input.name)))) {
      return { dir: path.join(dir, input.name), name: input.name };
    }
    return { dir, name: input.name ?? path.basename(dir) };
  }
  if (!input.name) throw new PackError('Give a function name, or pass --dir <path>.');
  for (const base of ['basefyio/functions', 'supabase/functions']) {
    const dir = path.resolve(input.cwd, base, input.name);
    if (await isDir(dir)) return { dir, name: input.name };
  }
  throw new PackError(`No directory for "${input.name}". Create it with:  basefyio functions new ${input.name}`);
}

// ── secrets ───────────────────────────────────────────────────────────────

export function validateSecretName(name: string): string | null {
  if (!SECRET_NAME_RE.test(name)) {
    return `"${name}" is not a valid secret name: 1 to 64 characters, upper-case letters, digits and "_", not starting with a digit.`;
  }
  const reserved = RESERVED_SECRET_PREFIXES.find((p) => name.startsWith(p));
  if (reserved) return `Names starting with ${reserved} are reserved for the platform.`;
  return null;
}

/** `NAME=value` (the value may contain "="). */
export function parseSecretArg(arg: string): { name: string; value: string } {
  const i = arg.indexOf('=');
  if (i <= 0) throw new PackError(`"${arg.split('=')[0]}" must be written NAME=value.`);
  return { name: arg.slice(0, i), value: arg.slice(i + 1) };
}

export interface EnvImport {
  secrets: Record<string, string>;
  /** Names left out because the platform reserves them or they are not valid secret names. */
  skipped: Array<{ name: string; reason: string }>;
}

/** Read a dotenv file's text. Reserved and invalid names are skipped and reported, never sent. */
export function parseEnvImport(text: string): EnvImport {
  const parsed = parseDotenv(text);
  const secrets: Record<string, string> = {};
  const skipped: EnvImport['skipped'] = [];
  for (const [name, value] of Object.entries(parsed)) {
    const problem = validateSecretName(name);
    if (problem) skipped.push({ name, reason: problem });
    else secrets[name] = value;
  }
  return { secrets, skipped };
}

// ── error mapping ─────────────────────────────────────────────────────────

export const NOT_ENABLED_MESSAGE = 'Functions is not enabled on this server.';

export interface MappedError {
  status?: number;
  code?: string;
  message: string;
}

/** What to print for a failed control-plane call. Understands Nest's `{ statusCode, code, message }` bodies. */
export function mapControlPlaneError(status: number | undefined, data: unknown): MappedError {
  const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const text = typeof data === 'string' ? data.trim() : '';
  if (status === 404 && !body && !text) return { status, message: NOT_ENABLED_MESSAGE };
  if (status === 404 && !(body?.code) && typeof body?.message === 'string' && /^Cannot (GET|POST|PUT|PATCH|DELETE) /.test(body.message)) {
    return { status, message: NOT_ENABLED_MESSAGE };
  }
  let message = typeof body?.message === 'string' ? body.message : '';
  if (Array.isArray(body?.message)) message = (body!.message as unknown[]).join('; ');
  if (!message && typeof body?.error === 'string') message = body.error;
  if (!message) message = text || `Request failed with status ${status ?? 'unknown'}`;
  const out: MappedError = { status, message };
  if (typeof body?.code === 'string' && body.code) out.code = body.code;
  return out;
}

export function formatMappedError(e: MappedError): string {
  return e.code ? `${e.code}: ${e.message}` : e.message;
}

// ── invoke ────────────────────────────────────────────────────────────────

/** `--header "Name: value"`. */
export function parseHeaderArg(arg: string): [string, string] {
  const i = arg.indexOf(':');
  if (i <= 0) throw new PackError(`Header "${arg}" must be written "Name: value".`);
  const name = arg.slice(0, i).trim();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new PackError(`"${name}" is not a valid header name.`);
  return [name, arg.slice(i + 1).trim()];
}

/** The body and Content-Type for `--data`: valid JSON is sent as JSON, anything else as text. */
export function encodeInvokeData(data: string | undefined): { body?: string; contentType?: string } {
  if (data === undefined) return {};
  try {
    JSON.parse(data);
    return { body: data, contentType: 'application/json' };
  } catch {
    return { body: data, contentType: 'text/plain; charset=utf-8' };
  }
}

export type InvokeOutcome =
  | { kind: 'ok'; status: number; text: string }
  | { kind: 'relay'; status: number; code?: string; message: string }
  | { kind: 'http'; status: number; text: string };

/** Classify an answer by contract v1: relay (platform) versus the function's own non-2xx. */
export function classifyInvokeResponse(status: number, headers: { get(name: string): string | null }, bodyText: string): InvokeOutcome {
  if (status >= 200 && status < 300) return { kind: 'ok', status, text: bodyText };
  const relay = headers.get('x-bf-relay-error')?.toLowerCase() === 'true' || headers.get('x-relay-error')?.toLowerCase() === 'true';
  if (!relay) return { kind: 'http', status, text: bodyText };
  let message = `Request failed with status ${status}`;
  let code: string | undefined;
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed && typeof parsed === 'object') {
      if (parsed.message) message = String(parsed.message);
      if (parsed.code !== undefined && parsed.code !== null && parsed.code !== '') code = String(parsed.code);
    }
  } catch {
    if (bodyText.trim()) message = bodyText.trim().slice(0, 500);
  }
  return { kind: 'relay', status, ...(code ? { code } : {}), message };
}

// ── logs ──────────────────────────────────────────────────────────────────

export interface LogItem {
  id: string;
  ts: string;
  level: string;
  invocationId?: string | null;
  message: string;
}

/**
 * Items of a poll that were not printed before. A poll with `since = last ts` repeats the entries
 * with that exact timestamp, so ids already seen are dropped.
 */
export function freshLogs(items: LogItem[], seen: Set<string>): LogItem[] {
  const out: LogItem[] = [];
  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

// ── several functions: deploy all, serve all ─────────────────────────────

export const hasEntrypoint = async (dir: string): Promise<boolean> => {
  for (const e of ENTRYPOINTS) if ((await fs.promises.stat(path.join(dir, e)).catch(() => null))?.isFile()) return true;
  return false;
};

/** The project's functions directory: `--dir` when given, else `basefyio/functions`, then `supabase/functions`. */
export async function findFunctionsRoot(cwd: string, dir?: string): Promise<string | null> {
  const candidates = dir ? [path.resolve(cwd, dir)] : [path.resolve(cwd, 'basefyio/functions'), path.resolve(cwd, 'supabase/functions')];
  for (const c of candidates) if ((await fs.promises.stat(c).catch(() => null))?.isDirectory()) return c;
  return null;
}

/**
 * The function directories under a functions root: every sub-directory with an entrypoint whose name is a valid
 * function name. `_shared` and names starting with `_` or `.` are never functions; others are reported as skipped.
 */
export async function listFunctionDirs(root: string): Promise<{ functions: Array<{ name: string; dir: string }>; skipped: Array<{ name: string; reason: string }> }> {
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const functions: Array<{ name: string; dir: string }> = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue;
    const dir = path.join(root, e.name);
    if (!(await hasEntrypoint(dir))) {
      skipped.push({ name: e.name, reason: `no ${ENTRYPOINTS[0]}` });
      continue;
    }
    const problem = validateFunctionName(e.name);
    if (problem) {
      skipped.push({ name: e.name, reason: problem });
      continue;
    }
    functions.push({ name: e.name, dir });
  }
  return { functions, skipped };
}

// ── download ──────────────────────────────────────────────────────────────

/** Read a .tar.gz from the server: regular files only, every path relative and inside the archive. */
export function untarGz(packed: Buffer, maxUnpacked: number = PACK_LIMITS.maxUnpackedBytes + 4 * 1024 * 1024): PackFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(packed, { maxOutputLength: maxUnpacked });
  } catch {
    throw new PackError('The downloaded archive could not be read.');
  }
  const files: PackFile[] = [];
  const seen = new Set<string>();
  let off = 0;
  let paxPath: string | null = null;
  const str = (h: Buffer, s: number, l: number) => {
    const slice = h.subarray(s, s + l);
    const nul = slice.indexOf(0);
    return slice.subarray(0, nul === -1 ? l : nul).toString('utf8');
  };
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const sizeText = str(h, 124, 12).trim();
    if (sizeText && !/^[0-7]+$/.test(sizeText)) throw new PackError('The downloaded archive has an unreadable header.');
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    const type = String.fromCharCode(h[156] || 0x30);
    const start = off + 512;
    if (start + size > tar.length) throw new PackError('The downloaded archive is truncated.');
    off = start + Math.ceil(size / 512) * 512;
    const data = tar.subarray(start, start + size);
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      if (m) paxPath = m[1];
      continue;
    }
    const prefix = str(h, 257, 6).startsWith('ustar') ? str(h, 345, 155) : '';
    const raw = paxPath ?? (prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100));
    paxPath = null;
    if (type === '5') continue;
    if (type !== '0' && type !== '7') throw new PackError(`The downloaded archive holds an entry of type ${type}; only files are expected.`);
    const p = raw.replace(/^(\.\/)+/, '');
    if (!p || p.includes('\\') || p.includes('\0') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new PackError(`The downloaded archive holds an unsafe path: ${JSON.stringify(raw)}`);
    }
    if (seen.has(p)) throw new PackError(`The downloaded archive holds ${p} twice.`);
    seen.add(p);
    files.push({ path: p, data: Buffer.from(data) });
  }
  return files;
}

export interface DownloadPlan {
  writes: Array<{ target: string; data: Buffer; shared: boolean }>;
  /** Existing files with other contents; written only with --force. */
  conflicts: string[];
  /** Existing files with the same contents; left alone. */
  same: string[];
}

/** Where each file of a downloaded version goes: the function's directory, and `_bf_shared/` to `../_shared/`. */
export async function planDownload(files: PackFile[], functionDir: string): Promise<DownloadPlan> {
  const sharedDir = path.join(path.dirname(path.resolve(functionDir)), SHARED_DIR);
  const plan: DownloadPlan = { writes: [], conflicts: [], same: [] };
  for (const f of files) {
    const shared = f.path.startsWith(SHARED_ARCHIVE_PREFIX);
    const rel = shared ? f.path.slice(SHARED_ARCHIVE_PREFIX.length) : f.path;
    const base = shared ? sharedDir : path.resolve(functionDir);
    const target = path.resolve(base, ...rel.split('/'));
    if (!target.startsWith(base + path.sep)) throw new PackError(`Refusing to write outside ${base}: ${f.path}`);
    const existing = await fs.promises.readFile(target).catch(() => null);
    if (existing && existing.equals(f.data)) {
      plan.same.push(target);
      continue;
    }
    if (existing) plan.conflicts.push(target);
    plan.writes.push({ target, data: f.data, shared });
  }
  return plan;
}

// ── schedules ─────────────────────────────────────────────────────────────

/** `--payload` as JSON; anything else is refused (the schedule sends it as the JSON body). */
export function parsePayloadArg(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new PackError('--payload must be JSON, for example \'{"job":"cleanup"}\'.');
  }
}

/** A cron expression has five fields (minute hour day month weekday, in the schedule's time zone); the server checks the rest. */
export function checkCronArg(cron: string): string {
  const c = cron.trim().replace(/\s+/g, ' ');
  if (c.split(' ').length !== 5) throw new PackError('The schedule must be a five-field cron expression such as "*/5 * * * *" (minute hour day month weekday).');
  return c;
}

/** --timezone: an IANA name this machine knows (the server checks it again). */
export function checkTimezoneArg(raw: string): string {
  const tz = raw.trim();
  try {
    if (!tz) throw new Error('empty');
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
  } catch {
    throw new PackError(`--timezone must be an IANA time zone such as Europe/Istanbul or UTC; "${raw}" is not one.`);
  }
  return tz;
}

/** --retries: 0 to 3. */
export function parseRetriesArg(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || n > 3) throw new PackError('--retries must be 0, 1, 2 or 3.');
  return n;
}

export const LOG_LEVELS = ['debug', 'info', 'log', 'warn', 'error'] as const;

/** --level warn,error -> "warn,error"; unknown names are refused. */
export function parseLevelArg(raw: string): string {
  const levels = [...new Set(raw.split(',').map((l) => l.trim().toLowerCase()).filter(Boolean))];
  const bad = levels.find((l) => !(LOG_LEVELS as readonly string[]).includes(l));
  if (!levels.length || bad) throw new PackError(`--level takes a comma list of ${LOG_LEVELS.join(', ')}.`);
  return levels.join(',');
}

/** --since: an ISO time, or a duration back from now such as 30s, 15m, 2h or 1d (logs are kept 7 days). */
export function parseSinceArg(raw: string, now = Date.now()): string {
  const m = /^(\d+)\s*([smhd])$/i.exec(raw.trim());
  if (m) {
    const unit = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2].toLowerCase() as 's' | 'm' | 'h' | 'd'];
    return new Date(now - Number(m[1]) * unit).toISOString();
  }
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) throw new PackError('--since must be an ISO time or a duration such as 15m, 2h or 1d.');
  return t.toISOString();
}

export const METRICS_RANGES = ['1h', '24h', '7d', '14d'] as const;

/** One line per figure for `functions stats`. */
export function formatStats(m: { range: string; totals: { calls: number; errors: number; serverErrors: number; rejected: number; coldStarts: number; p50Ms: number | null; p95Ms: number | null; avgCpuMs: number | null } }): Array<[string, string]> {
  const t = m.totals;
  const pct = (n: number) => (t.calls ? `${Math.round((n * 1000) / t.calls) / 10}%` : '-');
  const msOf = (v: number | null) => (v === null ? '-' : `${v} ms`);
  return [
    ['Range', m.range],
    ['Calls', String(t.calls)],
    ['Errors', `${t.errors} (${pct(t.errors)})`],
    ['Server errors', `${t.serverErrors} (${pct(t.serverErrors)})`],
    ['Refused before running', String(t.rejected)],
    ['Cold starts', String(t.coldStarts)],
    ['Duration p50', msOf(t.p50Ms)],
    ['Duration p95', msOf(t.p95Ms)],
    ['CPU per call (avg)', msOf(t.avgCpuMs)],
  ];
}

// ── serve ─────────────────────────────────────────────────────────────────

/** Variables the platform sets for every function; a local .env may not override them (as on the server). */
export function servedEnv(input: {
  name: string;
  projectEnv: Record<string, string>;
  fileEnv: Record<string, string>;
  projectId?: string;
  supabaseCompat?: boolean;
}): { env: Record<string, string>; skipped: Array<{ name: string; reason: string }> } {
  const { secrets, skipped } = parseEnvImport(Object.entries(input.fileEnv).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n'));
  const env: Record<string, string> = { ...secrets };
  const url = (input.projectEnv.BASEFYIO_API_URL ?? '').replace(/\/+$/, '').replace(/\/api$/, '');
  env.BASEFYIO_URL = url;
  env.BASEFYIO_ANON_KEY = input.projectEnv.BASEFYIO_ANON_KEY ?? '';
  env.BASEFYIO_SERVICE_ROLE_KEY = input.projectEnv.BASEFYIO_SERVICE_KEY ?? '';
  env.BASEFYIO_PROJECT_ID = input.projectId ?? input.projectEnv.BASEFYIO_PROJECT_ID ?? '';
  env.BASEFYIO_FUNCTION_NAME = input.name;
  env.BASEFYIO_REGION = 'local';
  if (input.supabaseCompat) {
    env.SUPABASE_URL = env.BASEFYIO_URL;
    env.SUPABASE_ANON_KEY = env.BASEFYIO_ANON_KEY;
    env.SUPABASE_SERVICE_ROLE_KEY = env.BASEFYIO_SERVICE_ROLE_KEY;
  }
  return { env, skipped };
}

/** Split a local request path `/functions/v1/<name>/<rest>` (also under `/api`) into the function and its sub-path. */
export function routeLocal(urlPath: string): { name: string; rest: string } | null {
  const m = /^(?:\/api)?\/functions\/v1\/([^/?#]+)(\/[^?#]*)?$/.exec(urlPath);
  if (!m) return null;
  let name: string;
  try {
    name = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return { name, rest: m[2] ?? '' };
}

/** The Deno flags `serve` runs a function with: the platform's permissions, the function's own config and lockfile. */
export function serveDenoArgs(input: {
  entry: string;
  functionDir: string;
  sharedDir: string | null;
  workDir: string;
  scratchDir: string;
  config: string | null;
  lock: string | null;
  memoryMb?: number;
  inspect?: string;
}): string[] {
  const read = [input.functionDir, ...(input.sharedDir ? [input.sharedDir] : []), input.workDir, input.scratchDir];
  return [
    'run',
    '--no-prompt',
    ...(input.config ? [`--config=${input.config}`] : ['--no-config']),
    ...(input.lock ? [`--lock=${input.lock}`, '--frozen'] : ['--no-lock']),
    ...(input.memoryMb ? [`--v8-flags=--max-old-space-size=${input.memoryMb}`] : []),
    ...(input.inspect !== undefined ? [input.inspect ? `--inspect=${input.inspect}` : '--inspect'] : []),
    '--allow-env',
    '--allow-net',
    `--allow-read=${read.join(',')}`,
    `--allow-write=${input.scratchDir},${input.workDir}`,
    input.entry,
  ];
}

/** One stdout line of a served function: a tagged console line (`\x1e{json}`) or plain output. */
export function parseShimLine(line: string): { level: string; message: string; invocationId: string } | null {
  if (!line.startsWith('\x1e')) return null;
  try {
    const j = JSON.parse(line.slice(1));
    if (j && typeof j.m === 'string') return { level: String(j.l ?? 'log'), message: j.m, invocationId: String(j.i ?? '') };
  } catch { /* plain */ }
  return null;
}
