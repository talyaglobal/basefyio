// basefyio functions runtime: the supervisor inside a sandbox (plan section 3.1, Stage 0 candidate 2).
//
// It loads built bundles pushed by the function router, runs one `deno` process per function with narrow
// permissions and a cleared environment (the project's own variables only), forwards invocations to the
// function over a per-function unix socket, and enforces the per-call limits: wall clock (whole call, body
// included), CPU time and memory (V8 heap flag plus an RSS watchdog), and the project's concurrency cap.
// Console output is tagged with the invocation id, secret values are redacted by exact match, and log lines
// and per-call usage go to the router's sink.
//
// Trust: the supervisor is inside the trust boundary of its sandbox; it never holds a platform secret. Every
// route except /healthz needs the runtime token (FN_RUNTIME_TOKEN), which no function process receives.
// The pod (Kubernetes) or the single-trust-domain compose host is the tenant boundary, not this process.

import { buildFunction } from "./build.ts";
import { unpackArtefact } from "./artefact.ts";

const PORT = Number(Deno.env.get("FN_RUNTIME_PORT") ?? 9000);
const HOST = Deno.env.get("FN_RUNTIME_HOST") ?? "0.0.0.0";
const TOKEN = Deno.env.get("FN_RUNTIME_TOKEN") ?? "";
// Canonical path: Deno's permission flags compare against the real path a relative file name resolves to.
await Deno.mkdir(Deno.env.get("FN_WORK_DIR") ?? "/tmp/bf-fn", { recursive: true });
const WORK = await Deno.realPath(Deno.env.get("FN_WORK_DIR") ?? "/tmp/bf-fn");
// Unix socket paths are limited to about 104 bytes, so sockets live under a short root of their own.
const SOCK_ROOT = Deno.env.get("FN_SOCK_DIR") ?? "/tmp/bff";
const DENO_DIR_BUILD = Deno.env.get("FN_BUILD_DENO_DIR") ?? "/tmp/bf-fn-build-cache";
const BUILD_PROXY = Deno.env.get("FN_BUILD_PROXY_URL") ?? "";
// Builds work outside the functions' directories (and the build cache needs an exec mount for the bundler).
const BUILD_WORK = Deno.env.get("FN_BUILD_WORK_DIR") ?? "/tmp/bf-build-work";
const BUILD_HOSTS = (Deno.env.get("FN_BUILD_HOSTS") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
const BUILD_TIMEOUT_MS = Number(Deno.env.get("FN_BUILD_TIMEOUT_MS") ?? 120_000);
const SINK_URL = Deno.env.get("FN_LOG_SINK_URL") ?? "";
const IDLE_MS = Number(Deno.env.get("FN_IDLE_MS") ?? 10 * 60_000);
const START_TIMEOUT_MS = Number(Deno.env.get("FN_START_TIMEOUT_MS") ?? 10_000);
const EXTRA_DENY = (Deno.env.get("FN_DENY_NET") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const IS_LINUX = Deno.build.os === "linux";
/**
 * Sandbox mode (Kubernetes driver): this runtime serves one project only. Its token is that project's token, its
 * log batches name the project, and a request for any other project is refused. FN_BUILD_ONLY: a build pod, which
 * never loads or runs a function. FN_NO_BUILD: a sandbox pod, which never builds (builds get their own pods).
 */
const ONLY_PROJECT = Deno.env.get("FN_PROJECT") ?? "";
const BUILD_ONLY = Deno.env.get("FN_BUILD_ONLY") === "1";
const NO_BUILD = Deno.env.get("FN_NO_BUILD") === "1";

if (!TOKEN || TOKEN.length < 16) {
  console.error("FN_RUNTIME_TOKEN (at least 16 characters) is required");
  Deno.exit(1);
}

// ── limits ────────────────────────────────────────────────────────────────────

export interface Limits {
  wallClockMs: number;
  cpuMs: number;
  memoryMb: number;
  concurrency: number;
}

const DEFAULT_LIMITS: Limits = { wallClockMs: 10_000, cpuMs: 1_000, memoryMb: 128, concurrency: 2 };

function clampLimits(raw: Partial<Limits> | undefined): Limits {
  const n = (v: unknown, d: number, lo: number, hi: number) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.floor(x))) : d;
  };
  return {
    wallClockMs: n(raw?.wallClockMs, DEFAULT_LIMITS.wallClockMs, 100, 400_000),
    cpuMs: n(raw?.cpuMs, DEFAULT_LIMITS.cpuMs, 10, 60_000),
    memoryMb: n(raw?.memoryMb, DEFAULT_LIMITS.memoryMb, 32, 4096),
    concurrency: n(raw?.concurrency, DEFAULT_LIMITS.concurrency, 1, 1000),
  };
}

// ── state ─────────────────────────────────────────────────────────────────────

interface Call {
  id: string;
  cpuStart: number;
}

interface Fn {
  key: string;
  project: string;
  slug: string;
  versionId: string;
  envDigest: string;
  dir: string;
  sockDir: string;
  socket: string;
  env: Record<string, string>;
  secrets: string[];
  limits: Limits;
  proc: Deno.ChildProcess | null;
  starting: Promise<void> | null;
  exitReason: string | null;
  calls: Map<string, Call>;
  lastUsed: number;
  cpuMs: number;
  rssMb: number;
  client: Deno.HttpClient | null;
  generation: number;
  /**
   * CPU used while no call is in flight (timers left running after an answer), metered across a window rather than
   * per idle stretch (F4): `idleFrom` is the CPU reading idle accounting continues from (null during calls), `idleUsed`
   * what the window has used so far.
   */
  idleFrom: number | null;
  idleUsed: number;
  idleWindowStart: number;
  /** Idle CPU not yet sent as an `idle` event. */
  idleUnreported: number;
  /** When the scratch directory was last measured. */
  diskCheckedAt: number;
  /** `waitUntil` work the function reports as pending (Stage 15; reported by the bundle's entry shim). */
  bgPending: number;
  /** Set while the process is being stopped gracefully; a new call waits for it and starts a fresh process. */
  stopping: Promise<void> | null;
}

const fns = new Map<string, Fn>();
/** Functions replaced by a newer load whose calls in flight still run (Stage 13: a reload never cuts a call). */
const retiring = new Set<Fn>();
const allFns = () => [...fns.values(), ...retiring];
const projectActive = new Map<string, number>();
const projectLimit = new Map<string, number>();
const fnKey = (project: string, slug: string) => `${project}/${slug}`;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** Scratch space one function may fill, in MB (FN_SCRATCH_MB). */
const SCRATCH_MB = Number(Deno.env.get("FN_SCRATCH_MB") ?? 64);
/** CPU a function may use while no call is in flight, per window, in ms (timers left running after an answer). */
const IDLE_CPU_MS = Number(Deno.env.get("FN_IDLE_CPU_MS") ?? 1_000);
const IDLE_CPU_WINDOW_MS = Number(Deno.env.get("FN_IDLE_CPU_WINDOW_MS") ?? 60_000);
/** How often an active function's scratch directory is measured (F6; the pod's or container's volume cap is the hard bound). */
const DISK_CHECK_MS = Number(Deno.env.get("FN_DISK_CHECK_MS") ?? 1_000);
/**
 * How long a function process has after the shutdown signal (SIGTERM) before it is killed: its `beforeunload` handlers
 * and pending `waitUntil` work get this long (Stage 15). Limit violations are still killed at once.
 */
const SHUTDOWN_GRACE_MS = Number(Deno.env.get("FN_SHUTDOWN_GRACE_MS") ?? 5_000);
/**
 * Variables a function's environment may never carry, whatever the API sends: the dynamic loader, libc, Deno, Node
 * and TLS controls, and the proxy and home settings the supervisor owns. A secret named LD_PRELOAD would otherwise
 * make the next start load a library the function wrote itself.
 */
export const FORBIDDEN_ENV = /^(LD_|DYLD_|DENO_|NODE_|NPM_|RUST_|MALLOC_|GLIBC_|SSL_CERT_|GCONV_PATH$|LOCPATH$|NLSPATH$|HOSTALIASES$|RES_OPTIONS$|LOCALDOMAIN$|TZDIR$|TMPDIR$|HOME$|PATH$|SHELL$|ALL_PROXY$|all_proxy$|NO_PROXY$|no_proxy$|BF_)/;

// ── relay errors (contract v1) ───────────────────────────────────────────────

function relay(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: { "content-type": "application/json", "x-bf-relay-error": "true" },
  });
}

/**
 * Response headers a function may not send (HIGH-1): hop-by-hop ones, and every control header (`x-bf-*`, and
 * the client relay markers) so that function code can never pass for a relay answer of the runtime or router.
 */
/** Content encodings Deno's fetch decodes on the way in (checked against Deno 2.9: deflate and zstd pass as they are). */
const DECODED_ENCODINGS = new Set(["gzip", "x-gzip", "br"]);

export function functionHeaderRefused(name: string): boolean {
  const k = name.toLowerCase();
  return HOP.has(k) || k.startsWith("x-bf-") || k === "x-relay-error" || k === "sb-error-code";
}

// ── log sink ──────────────────────────────────────────────────────────────────

type SinkEvent =
  | { type: "log"; project: string; slug: string; invocationId: string; ts: string; level: string; message: string }
  | { type: "end"; project: string; slug: string; invocationId: string; ts: string; cpuMs: number; outcome: string }
  /** CPU a function used while no call was in flight (L3): metered as compute like a call's. */
  | { type: "idle"; project: string; slug: string; ts: string; cpuMs: number };

const sinkBuffer: SinkEvent[] = [];
let sinkDropped = 0;
const SINK_MAX = 5000;

function emit(e: SinkEvent) {
  if (sinkBuffer.length >= SINK_MAX) {
    sinkDropped++;
    return;
  }
  sinkBuffer.push(e);
}

async function flushSink() {
  if (!sinkBuffer.length) return;
  const batch = sinkBuffer.splice(0, 500);
  if (!SINK_URL) return; // no sink configured (tests read /v1/debug/sink instead)
  try {
    const res = await fetch(SINK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bf-runtime-token": TOKEN, ...(ONLY_PROJECT ? { "x-bf-runtime-project": ONLY_PROJECT } : {}) },
      body: JSON.stringify({ events: batch, dropped: sinkDropped }),
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel();
    if (res.ok) sinkDropped = 0;
    else sinkDropped += batch.length;
  } catch {
    sinkDropped += batch.length;
  }
}
const debugSink: SinkEvent[] = [];
setInterval(() => {
  if (!SINK_URL) {
    debugSink.push(...sinkBuffer.splice(0));
    if (debugSink.length > 2000) debugSink.splice(0, debugSink.length - 2000);
  } else void flushSink();
}, 500);

// ── log capture and redaction ────────────────────────────────────────────────

const MAX_LINE = 10_000;
const MAX_CALL_LOG_BYTES = 256 * 1024;
const callLogBytes = new Map<string, number>();

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join("[redacted]");
  return out;
}

/** Cut a log line to MAX_LINE characters and say how many were cut (the stored line may be a few characters longer). */
export function clipLine(message: string): string {
  if (message.length <= MAX_LINE) return message;
  return message.slice(0, MAX_LINE) + `… [truncated ${message.length - MAX_LINE} chars]`;
}

function logLine(fn: Fn, raw: string, stream: "stdout" | "stderr") {
  let inv = "";
  let level = stream === "stderr" ? "error" : "log";
  let message = raw;
  if (raw.startsWith("\x1e")) {
    try {
      const j = JSON.parse(raw.slice(1));
      // Pending `waitUntil` work as the entry shim reports it (Stage 15). Function code can write this line too; it only
      // changes its own allowance, which the budget below bounds whatever the line says.
      if (typeof j.w === "number" && j.m === undefined) {
        fn.bgPending = Math.max(0, Math.min(100_000, Math.floor(j.w)));
        return;
      }
      inv = typeof j.i === "string" ? j.i : "";
      level = typeof j.l === "string" ? j.l : level;
      message = typeof j.m === "string" ? j.m : String(j.m);
    } catch { /* keep the raw line */ }
  }
  // Only a call in flight on this function may own a line; anything else is the function's own.
  if (inv && !fn.calls.has(inv)) inv = "";
  message = redact(message, fn.secrets);
  message = clipLine(message);
  if (inv) {
    const used = callLogBytes.get(inv) ?? 0;
    if (used >= MAX_CALL_LOG_BYTES) return;
    const next = used + message.length;
    callLogBytes.set(inv, next);
    if (next >= MAX_CALL_LOG_BYTES) message = "[log output of this call dropped past 256 KB]";
  }
  emit({ type: "log", project: fn.project, slug: fn.slug, invocationId: inv, ts: new Date().toISOString(), level, message });
}

/**
 * A line the platform itself writes to a call's log (#614): a timeout, or a CPU, memory or disk stop, shows under Logs
 * and on the invocation, not only as the call's status. Level `error`; the text is the platform's own, never the function's.
 */
function platformLog(fn: Fn, invocationId: string, message: string) {
  emit({ type: "log", project: fn.project, slug: fn.slug, invocationId, ts: new Date().toISOString(), level: "error", message });
}

async function pump(fn: Fn, stream: ReadableStream<Uint8Array>, kind: "stdout" | "stderr") {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        logLine(fn, buf.slice(0, nl), kind);
        buf = buf.slice(nl + 1);
      }
      if (buf.length > MAX_LINE * 2) {
        logLine(fn, buf, kind);
        buf = "";
      }
    }
  } catch { /* process gone */ }
  if (buf) logLine(fn, buf, kind);
}

// ── process stats ─────────────────────────────────────────────────────────────

const PAGE = 4096;
const TICKS = 100;

async function procStats(pid: number): Promise<{ cpuMs: number; rssMb: number } | null> {
  try {
    if (IS_LINUX) {
      const stat = await Deno.readTextFile(`/proc/${pid}/stat`);
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const cpuMs = ((Number(fields[11]) + Number(fields[12])) * 1000) / TICKS;
      const statm = (await Deno.readTextFile(`/proc/${pid}/statm`)).split(" ");
      return { cpuMs, rssMb: (Number(statm[1]) * PAGE) / 1048576 };
    }
    const out = await new Deno.Command("ps", { args: ["-o", "rss=,time=", "-p", String(pid)], stdout: "piped", stderr: "null" }).output();
    const [rss, time] = new TextDecoder().decode(out.stdout).trim().split(/\s+/);
    if (!rss || !time) return null;
    const parts = time.split(":").map(Number);
    const secs = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    return { cpuMs: secs * 1000, rssMb: Number(rss) / 1024 };
  } catch {
    return null;
  }
}

/** Bytes under a directory (stops counting past 20,000 entries; then it is surely too much). */
async function dirBytes(path: string): Promise<number> {
  let total = 0;
  let entries = 0;
  const walk = async (p: string): Promise<void> => {
    for await (const e of Deno.readDir(p)) {
      if (++entries > 20_000) {
        total = Number.MAX_SAFE_INTEGER;
        return;
      }
      const full = `${p}/${e.name}`;
      if (e.isDirectory) await walk(full);
      else {
        try {
          total += (await Deno.lstat(full)).size;
        } catch { /* gone */ }
      }
    }
  };
  try {
    await walk(path);
  } catch { /* missing */ }
  return total;
}

function reportIdle(fn: Fn) {
  const ms = Math.round(fn.idleUnreported);
  fn.idleUnreported = 0;
  if (ms > 0) emit({ type: "idle", project: fn.project, slug: fn.slug, ts: new Date().toISOString(), cpuMs: ms });
}

function kill(fn: Fn, reason: string) {
  if (!fn.proc) return;
  fn.exitReason = reason;
  try {
    fn.proc.kill("SIGKILL");
  } catch { /* already gone */ }
}

/**
 * Stop a function process gracefully (Stage 15): SIGTERM, which the entry shim turns into a `beforeunload` event and a
 * wait for pending `waitUntil` work, then SIGKILL after SHUTDOWN_GRACE_MS. Used for idle, replaced and shut-down
 * processes and for background work past its budget; a limit violation is killed at once (kill above).
 */
function stop(fn: Fn, reason: string): Promise<void> {
  if (fn.stopping) return fn.stopping;
  const proc = fn.proc;
  if (!proc) return Promise.resolve();
  fn.exitReason = reason;
  try {
    proc.kill("SIGTERM");
  } catch {
    return Promise.resolve();
  }
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch { /* gone */ }
  }, SHUTDOWN_GRACE_MS);
  fn.stopping = proc.status.then(() => undefined, () => undefined).finally(() => {
    clearTimeout(timer);
    fn.stopping = null;
  });
  return fn.stopping;
}

/**
 * A function replaced by a new load (new version or environment): new calls already go to the new one; the calls in
 * flight here finish (bounded by their own wall clock), then the process is stopped gracefully and its files removed.
 */
async function retire(fn: Fn) {
  retiring.add(fn);
  try {
    const until = Date.now() + fn.limits.wallClockMs + 5_000;
    while (fn.calls.size > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    await stop(fn, "replaced");
    kill(fn, "replaced");
  } finally {
    fn.client?.close();
    retiring.delete(fn);
    await Deno.remove(fn.dir, { recursive: true }).catch(() => {});
    await Deno.remove(fn.sockDir, { recursive: true }).catch(() => {});
  }
}

let watching = false;
setInterval(async () => {
  if (watching) return;
  watching = true;
  try {
    for (const fn of allFns()) {
      if (!fn.proc || fn.stopping) continue;
      // A process still starting is never idle (#560): its call is registered only once it listens, so the old
      // `lastUsed` of the stopped process made a cold start look idle and it was stopped under the call (502 "idle").
      if (fn.calls.size === 0 && !fn.starting && Date.now() - fn.lastUsed > IDLE_MS) {
        void stop(fn, "idle");
        continue;
      }
      // Work after the response (Stage 15): pending `waitUntil` work may run for the plan's wall-clock limit after the
      // last call ended; past it the process gets the shutdown signal (and its grace), then it is killed.
      if (fn.calls.size === 0 && fn.bgPending > 0 && Date.now() - fn.lastUsed > fn.limits.wallClockMs) {
        void stop(fn, `Background work (waitUntil) ran past its budget (${fn.limits.wallClockMs} ms after the response) and was stopped.`);
        continue;
      }
      const st = await procStats(fn.proc.pid);
      if (!st) continue;
      fn.cpuMs = st.cpuMs;
      fn.rssMb = st.rssMb;
      if (Date.now() - fn.idleWindowStart > IDLE_CPU_WINDOW_MS) {
        fn.idleWindowStart = Date.now();
        fn.idleUsed = 0;
      }
      if (fn.calls.size === 0 && fn.idleFrom !== null) {
        const delta = Math.max(0, st.cpuMs - fn.idleFrom);
        fn.idleUsed += delta;
        fn.idleUnreported += delta;
        fn.idleFrom = st.cpuMs;
        if (fn.idleUnreported >= 250) reportIdle(fn);
        // While `waitUntil` work is pending inside its budget, the plan's per-call CPU applies instead of the idle allowance.
        const allowance = fn.bgPending > 0 && Date.now() - fn.lastUsed <= fn.limits.wallClockMs ? Math.max(IDLE_CPU_MS, fn.limits.cpuMs) : IDLE_CPU_MS;
        if (fn.idleUsed > Math.max(allowance, 50)) {
          reportIdle(fn);
          kill(fn, `The function kept using CPU after answering (more than ${allowance} ms between calls in ${Math.round(IDLE_CPU_WINDOW_MS / 1000)} s) and was stopped.`);
          continue;
        }
      }
      // Active functions are measured often; an idle one cannot write.
      const recent = fn.calls.size > 0 || Date.now() - fn.lastUsed < 10_000 || fn.idleUsed > 0;
      if (Date.now() - fn.diskCheckedAt > (recent ? DISK_CHECK_MS : 5_000)) {
        fn.diskCheckedAt = Date.now();
        const used = await dirBytes(`${fn.dir}/scratch`);
        if (used > SCRATCH_MB * 1024 * 1024) {
          kill(fn, `The function wrote more than ${SCRATCH_MB} MB of files and was stopped; its files were removed.`);
          await Deno.remove(`${fn.dir}/scratch`, { recursive: true }).catch(() => {});
          await Deno.mkdir(`${fn.dir}/scratch`, { recursive: true, mode: 0o700 }).catch(() => {});
          continue;
        }
      }
      // Memory outside the JS heap is caught here, at twice the limit (the heap flag catches the rest).
      if (st.rssMb > fn.limits.memoryMb * 2 + 64) {
        kill(fn, `The function used more than its memory limit (${fn.limits.memoryMb} MB) and was stopped.`);
        continue;
      }
      // CPU time is per process and shared by the calls in flight on it.
      for (const c of fn.calls.values()) {
        if (st.cpuMs - c.cpuStart > fn.limits.cpuMs * Math.max(1, fn.calls.size)) {
          kill(fn, `The function used more than its CPU time limit (${fn.limits.cpuMs} ms per call) and was stopped.`);
          break;
        }
      }
    }
  } finally {
    watching = false;
  }
}, IS_LINUX ? 50 : 200);

// ── function processes ────────────────────────────────────────────────────────

const ownAddresses: string[] = (() => {
  try {
    return Deno.networkInterfaces().map((i) => i.address);
  } catch {
    return [];
  }
})();

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipToInt = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
const intToIp = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");

/** An IPv4 range without one address, as the ranges that cover the rest of it. Other entries come back unchanged. */
export function withoutAddress(range: string, ip: string): string[] {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/.exec(range);
  if (!m || !IPV4.test(ip)) return [range];
  const len = m[2] === undefined ? 32 : Number(m[2]);
  const base = ipToInt(m[1]);
  const addr = ipToInt(ip);
  const size = 2 ** (32 - len);
  const start = base - (base % size);
  if (addr < start || addr >= start + size) return [range];
  const out: string[] = [];
  for (let l = len + 1; l <= 32; l++) {
    const block = 2 ** (32 - l);
    const sibling = (addr - (addr % block)) ^ 0; // start of the address's block at length l
    const other = Math.floor(sibling / block) % 2 === 0 ? sibling + block : sibling - block;
    out.push(`${intToIp(other)}/${l}`);
  }
  return out;
}

function readHostsFile(): string {
  try {
    return Deno.readTextFileSync("/etc/hosts");
  } catch {
    return "";
  }
}

/** IPv4 addresses /etc/hosts gives a name. */
export function hostsLookup(name: string, hostsFile: string): string[] {
  const out: string[] = [];
  for (const line of hostsFile.split("\n")) {
    const [ip, ...names] = line.replace(/#.*/, "").trim().split(/\s+/);
    if (ip && IPV4.test(ip) && names.includes(name)) out.push(ip);
  }
  return out;
}

function isLoopbackHost(h: string): boolean {
  return h === "localhost" || h.startsWith("127.") || h === "::1" || h === "[::1]";
}

/**
 * --deny-net for a function. Loopback, link-local and this sandbox's own addresses are denied, so a function
 * cannot reach the supervisor or a sibling over TCP (siblings listen on unix sockets in directories the
 * function cannot read). The network policy is the enforcement; this is the second layer. When the egress
 * proxy itself is on loopback (a development setup, not an isolation mode) only the supervisor's own port
 * is denied there.
 */
export function denyNet(proxyUrl: string | undefined, hostsFile = readHostsFile()): string[] {
  let proxyHost = "";
  try {
    if (proxyUrl) proxyHost = new URL(proxyUrl).hostname.replace(/^\[|\]$/g, "");
  } catch { /* none */ }
  // The proxy must stay reachable even when an operator range (FN_DENY_NET, e.g. 10.0.0.0/8) holds its address
  // (N3): such a range is split around the proxy's address. In a sandbox pod the proxy's name is pinned in
  // /etc/hosts (there is no DNS there, N2).
  const proxyIps = proxyHost ? (IPV4.test(proxyHost) ? [proxyHost] : hostsLookup(proxyHost, hostsFile)) : [];
  const extra = EXTRA_DENY.flatMap((range) => proxyIps.reduce<string[]>((acc, ip) => acc.flatMap((r) => withoutAddress(r, ip)), [range]));
  // Deno takes IPv6 only as single addresses (no IPv6 ranges); link-local and unique-local IPv6 ranges are left to the
  // network policy, which allows the runtime nothing but the router and the egress proxy.
  const deny = ["169.254.0.0/16", "0.0.0.0", "[::]", "[fd00:ec2::254]", ...extra];
  if (proxyHost && isLoopbackHost(proxyHost)) {
    deny.push(`127.0.0.1:${PORT}`, `localhost:${PORT}`);
  } else {
    deny.push("127.0.0.0/8", "localhost", "[::1]", "[::ffff:127.0.0.1]");
  }
  for (const a of ownAddresses) {
    if (a === proxyHost || isLoopbackHost(a) || a.includes("%")) continue;
    deny.push(a.includes(":") ? `[${a}]` : a);
  }
  return deny;
}

function start(fn: Fn): Promise<void> {
  if (fn.proc && !fn.stopping) return Promise.resolve();
  if (fn.starting) return fn.starting;
  fn.starting = (async () => {
    try {
      // A process still in its shutdown grace finishes first; the call then gets a fresh one.
      if (fn.stopping) await fn.stopping;
      if (fn.proc) kill(fn, "replaced by a fresh process");
      await Deno.remove(fn.socket).catch(() => {});
      fn.exitReason = null;
      const env: Record<string, string> = { ...fn.env, BF_SOCKET: fn.socket, DENO_DIR: `${fn.dir}/.deno`, NO_COLOR: "1", NODE_USE_ENV_PROXY: "1", DENO_NO_UPDATE_CHECK: "1" };
      const args = [
        "run",
        "--no-prompt",
        "--no-config",
        "--no-lock",
        `--v8-flags=--max-old-space-size=${fn.limits.memoryMb}`,
        "--allow-env",
        "--allow-net",
        `--deny-net=${denyNet(fn.env.HTTPS_PROXY).join(",")}`,
        // Code is readable, never writable; files go to scratch (noexec mounts in compose and Kubernetes).
        `--allow-read=${fn.dir}/code,${fn.dir}/scratch,${fn.sockDir}`,
        `--allow-write=${fn.dir}/scratch,${fn.sockDir}`,
        `${fn.dir}/code/index.js`,
      ];
      const proc = new Deno.Command(Deno.execPath(), { args, env, clearEnv: true, cwd: `${fn.dir}/scratch`, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
      fn.proc = proc;
      fn.generation++;
      fn.idleFrom = null; // accounted from the end of the first call
      fn.idleUsed = 0;
      fn.idleWindowStart = Date.now();
      fn.idleUnreported = 0;
      fn.bgPending = 0;
      const gen = fn.generation;
      void pump(fn, proc.stdout, "stdout");
      void pump(fn, proc.stderr, "stderr");
      let exited = false;
      void proc.status.then((s) => {
        exited = true;
        if (fn.generation === gen) {
          fn.proc = null;
          if (!fn.exitReason) fn.exitReason = `The function process exited (code ${s.code}${s.signal ? `, ${s.signal}` : ""}).`;
        }
      });
      const deadline = Date.now() + START_TIMEOUT_MS;
      for (;;) {
        if (exited) throw new Error(fn.exitReason ?? "The function exited while starting.");
        try {
          const c = await Deno.connect({ transport: "unix", path: fn.socket });
          c.close();
          break;
        } catch {
          if (Date.now() > deadline) {
            kill(fn, "The function did not start in time.");
            throw new Error("The function did not start in time.");
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      }
      fn.client?.close();
      fn.client = Deno.createHttpClient({ proxy: { transport: "unix", path: fn.socket } } as unknown as Deno.CreateHttpClientOptions);
    } finally {
      fn.starting = null;
    }
  })();
  return fn.starting;
}

async function unloadFn(fn: Fn) {
  kill(fn, "unloaded");
  fn.client?.close();
  if (fns.get(fn.key) === fn) fns.delete(fn.key);
  retiring.delete(fn);
  await Deno.remove(fn.dir, { recursive: true }).catch(() => {});
  await Deno.remove(fn.sockDir, { recursive: true }).catch(() => {});
}

// ── load ──────────────────────────────────────────────────────────────────────

interface LoadBody {
  versionId: string;
  envDigest: string;
  bundle: string; // base64
  bundleSha256: string;
  env: Record<string, string>;
  limits?: Partial<Limits>;
}

function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(b: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Bytes a loaded artefact (bundle plus static files) may unpack to: the build's cap with room for tar overhead. */
const MAX_ARTEFACT_UNPACKED = 24 * 1024 * 1024;

async function load(project: string, slug: string, body: LoadBody): Promise<Response> {
  if (!body || typeof body.bundle !== "string" || !SAFE_ID.test(String(body.versionId)) || typeof body.envDigest !== "string") {
    return relay(400, "bad_request", "versionId, envDigest and bundle are required.");
  }
  const artefactBytes = b64decode(body.bundle);
  if ((await sha256Hex(artefactBytes)) !== body.bundleSha256) return relay(400, "bad_request", "The bundle does not match its sha256.");
  // The bundle alone, or the bundle with the function's static files (artefact.ts).
  let artefact;
  try {
    artefact = await unpackArtefact(artefactBytes, MAX_ARTEFACT_UNPACKED);
  } catch (err) {
    return relay(400, "bad_request", `The bundle could not be read: ${(err as Error).message}`);
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(body.env ?? {})) {
    if (!ENV_NAME.test(k) || FORBIDDEN_ENV.test(k) || typeof v !== "string") return relay(400, "bad_request", `Invalid environment variable ${JSON.stringify(k)}.`);
    env[k] = v;
  }
  const limits = clampLimits(body.limits);
  const key = fnKey(project, slug);
  const old = fns.get(key);
  if (old) {
    // Stage 13: calls in flight on the old process finish; new calls go to the new one.
    fns.delete(key);
    void retire(old);
  }
  // A directory of its own per load: the old process may still read its code while it drains.
  const dir = `${WORK}/${project}/${slug}-${body.versionId}-${crypto.randomUUID().slice(0, 8)}`;
  await Deno.mkdir(`${dir}/code`, { recursive: true, mode: 0o700 });
  await Deno.mkdir(`${dir}/scratch`, { recursive: true, mode: 0o700 });
  await Deno.writeFile(`${dir}/code/index.js`, artefact.bundle, { mode: 0o400 });
  // Static files beside the bundle, read-only; the function's write permission covers its scratch directory only.
  for (const a of artefact.assets) {
    const target = `${dir}/code/${a.path}`;
    await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true, mode: 0o700 });
    await Deno.writeFile(target, a.data, { mode: 0o400, createNew: true });
  }
  // Values worth redacting: the secrets and keys the platform injected (variable names are not secret).
  const secrets = Object.entries(env)
    .filter(([k]) => !/^(BASEFYIO_URL|BASEFYIO_PROJECT_ID|BASEFYIO_FUNCTION_NAME|BASEFYIO_REGION|SUPABASE_URL|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/.test(k))
    .map(([, v]) => v)
    .filter((v) => v.length >= 4);
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "BASEFYIO_DB_URL", "SUPABASE_DB_URL"]) {
    // The proxy credential and the database password (Stage 17) are redacted on their own too.
    if (env[k]) {
      try {
        const pw = decodeURIComponent(new URL(env[k]).password);
        if (pw.length >= 4) secrets.push(pw);
      } catch { /* not a URL */ }
    }
  }
  const sockDir = `${SOCK_ROOT}/${(await sha256Hex(new TextEncoder().encode(`${key}/${body.versionId}/${crypto.randomUUID()}`))).slice(0, 16)}`;
  await Deno.mkdir(sockDir, { recursive: true, mode: 0o700 });
  const fn: Fn = {
    key,
    project,
    slug,
    versionId: body.versionId,
    envDigest: body.envDigest,
    dir,
    sockDir,
    socket: `${sockDir}/s`,
    env,
    secrets,
    limits,
    proc: null,
    starting: null,
    exitReason: null,
    calls: new Map(),
    lastUsed: Date.now(),
    cpuMs: 0,
    rssMb: 0,
    client: null,
    generation: 0,
    idleFrom: null,
    idleUsed: 0,
    idleWindowStart: Date.now(),
    idleUnreported: 0,
    diskCheckedAt: 0,
    bgPending: 0,
    stopping: null,
  };
  fns.set(key, fn);
  projectLimit.set(project, limits.concurrency);
  try {
    await start(fn);
  } catch (err) {
    return relay(502, "function_crashed", `The function failed to start: ${redact((err as Error).message, secrets)}`);
  }
  return Response.json({ loaded: true, versionId: fn.versionId });
}

// ── invoke ────────────────────────────────────────────────────────────────────

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate", "host", "content-length"]);
/** Event headers the API sets on a trigger delivery or an asynchronous call (Stage 16); the gateway drops them from callers. */
const EVENT_HEADERS = ["x-bf-event-id", "x-bf-event-type", "x-bf-event-attempt", "x-bf-event-project", "x-bf-event-table", "x-bf-event-signature"];

async function invoke(req: Request, project: string, slug: string, rest: string, search: string): Promise<Response> {
  const fn = fns.get(fnKey(project, slug));
  const wantVersion = req.headers.get("x-bf-version-id") ?? "";
  const wantEnv = req.headers.get("x-bf-env-digest") ?? "";
  if (!fn || fn.versionId !== wantVersion || fn.envDigest !== wantEnv) {
    return relay(409, "need_bundle", "The function is not loaded with this version and environment.");
  }
  const id = req.headers.get("x-bf-invocation-id") ?? crypto.randomUUID();
  if (!SAFE_ID.test(id) || fn.calls.has(id)) return relay(400, "bad_request", "Invalid invocation id.");

  const active = projectActive.get(project) ?? 0;
  if (active >= (projectLimit.get(project) ?? fn.limits.concurrency)) {
    return relay(429, "rate_limited", `The project already runs ${active} calls at once, its limit.`);
  }
  projectActive.set(project, active + 1);
  let released = false;
  const call: Call = { id, cpuStart: fn.cpuMs };
  fn.idleFrom = null;
  const started = Date.now();
  let outcome = "ok";
  const finish = () => {
    if (released) return;
    released = true;
    projectActive.set(project, Math.max(0, (projectActive.get(project) ?? 1) - 1));
    fn.calls.delete(id);
    fn.lastUsed = Date.now();
    callLogBytes.delete(id);
    // A fresh CPU reading at the end of the call (L3): the call is charged up to now, and idle accounting starts
    // from here (the call's own CPU is not idle CPU).
    const pid = fn.proc?.pid;
    const ended = new Date().toISOString();
    void (pid === undefined ? Promise.resolve(null) : procStats(pid)).then((st) => {
      if (st && fn.proc?.pid === pid) {
        fn.cpuMs = Math.max(fn.cpuMs, st.cpuMs);
        if (fn.calls.size === 0) fn.idleFrom = st.cpuMs;
      }
      emit({ type: "end", project, slug, invocationId: id, ts: ended, cpuMs: Math.max(0, Math.round((st?.cpuMs ?? fn.cpuMs) - call.cpuStart)), outcome });
    });
  };

  let cold = false;
  // The call counts as use from its arrival, before a cold start (#560), not only once the process answers.
  fn.lastUsed = Date.now();
  try {
    if (!fn.proc || fn.stopping) {
      cold = true;
      await start(fn);
    }
  } catch (err) {
    outcome = "crashed";
    platformLog(fn, id, redact((err as Error).message, fn.secrets));
    finish();
    return relay(502, "function_crashed", redact((err as Error).message, fn.secrets));
  }
  fn.calls.set(id, call);
  fn.lastUsed = Date.now();
  // Procstats may not have sampled this process yet; take the baseline now.
  if (fn.proc) {
    const st = await procStats(fn.proc.pid);
    if (st) {
      fn.cpuMs = st.cpuMs;
      call.cpuStart = st.cpuMs;
    }
  }

  const headers = new Headers();
  for (const [k, v] of req.headers) {
    const lk = k.toLowerCase();
    if (HOP.has(lk) || lk.startsWith("x-bf-")) continue;
    headers.set(k, v);
  }
  headers.set("x-bf-invocation-id", id);
  // Set only by the API (the gateway drops every inbound x-bf-* header): "cron" for a scheduled run.
  const trigger = req.headers.get("x-bf-trigger");
  if (trigger === "cron" || trigger === "event" || trigger === "async") headers.set("x-bf-trigger", trigger);
  // Stage 16: an event delivery or an asynchronous call names its event (also set only by the API).
  if (trigger === "event" || trigger === "async") {
    for (const name of EVENT_HEADERS) {
      const v = req.headers.get(name);
      if (v && v.length <= 512 && /^[\x20-\x7e]*$/.test(v)) headers.set(name, v);
    }
  }
  // A browser preflight the API handed to a function answering its own (cors.mode "function"): it was not
  // authenticated and carries no credential (set only by the API, on OPTIONS only).
  if (req.method === "OPTIONS" && req.headers.get("x-bf-preflight") === "1") headers.set("x-bf-preflight", "1");
  // The caller's address as the API saw it (H8): the documented replacement for x-forwarded-for, set only by the API.
  const clientIp = req.headers.get("x-bf-client-ip");
  if (clientIp && /^[0-9A-Fa-f:.]{2,45}$/.test(clientIp)) headers.set("x-bf-client-ip", clientIp);
  const host = req.headers.get("x-bf-forwarded-host") ?? "localhost";
  const proto = req.headers.get("x-bf-forwarded-proto") === "http" ? "http" : "https";
  const target = `${proto}://${host}/${slug}${rest}${search}`;

  const abort = new AbortController();
  let timedOut = false;
  // Set once the body is streaming: the wall clock then cuts the stream itself, at once.
  let cut: (() => void) | null = null;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
    cut?.();
  }, fn.limits.wallClockMs);

  let res: Response;
  try {
    // A fetch on a unix-socket client: host and scheme in the URL are only what the function sees.
    res = await fetch(target, {
      method: req.method,
      headers,
      body: req.body,
      redirect: "manual",
      signal: abort.signal,
      client: fn.client!,
    } as RequestInit);
  } catch {
    clearTimeout(timer);
    if (timedOut) {
      outcome = "timeout";
      platformLog(fn, id, `The function did not answer within its wall-clock limit (${fn.limits.wallClockMs} ms) and the call was stopped.`);
      finish();
      return relay(504, "function_timeout", `The function did not answer within its wall-clock limit (${fn.limits.wallClockMs} ms).`);
    }
    // Let the exit status land so the reason is known.
    await new Promise((r) => setTimeout(r, 30));
    outcome = "crashed";
    const reason = fn.exitReason && fn.exitReason !== "idle" ? fn.exitReason : "The function process stopped while handling the call.";
    platformLog(fn, id, redact(reason, fn.secrets));
    finish();
    return relay(502, "function_crashed", reason);
  }

  const out = new Headers();
  for (const [k, v] of res.headers) if (!functionHeaderRefused(k)) out.append(k, v);
  // fetch has already decoded a gzip or brotli body: the header no longer describes it (content-length is dropped too).
  if (DECODED_ENCODINGS.has((res.headers.get("content-encoding") ?? "").trim().toLowerCase())) out.delete("content-encoding");
  if (cold) out.set("x-bf-cold-start", "1");
  out.set("x-bf-invocation-id", id);
  // The body is re-streamed without its content-length; the API needs the size to refuse an oversized answer with a 502
  // before sending anything (#613). Only for an unencoded body, whose declared size is the size that will arrive.
  const declaredLength = res.headers.get("content-length");
  if (declaredLength && /^\d{1,15}$/.test(declaredLength) && !res.headers.get("content-encoding")) out.set("x-bf-body-length", declaredLength);
  if (!res.body) {
    clearTimeout(timer);
    finish();
    return new Response(null, { status: res.status, headers: out });
  }
  // The wall clock covers the body too: a stream past the limit is cut.
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      cut = () => {
        outcome = "timeout";
        platformLog(fn, id, `The function's wall-clock limit (${fn.limits.wallClockMs} ms) was reached while the response was streaming; the response was cut.`);
        finish();
        try {
          controller.error(new Error("The function's wall-clock limit was reached; the response was cut."));
        } catch { /* already closed */ }
        reader.cancel().catch(() => {});
      };
    },
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          clearTimeout(timer);
          finish();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        clearTimeout(timer);
        outcome = timedOut ? "timeout" : "crashed";
        if (!timedOut) {
          const why = fn.exitReason && fn.exitReason !== "idle" ? fn.exitReason : "The function process stopped while the response was streaming.";
          platformLog(fn, id, redact(why, fn.secrets));
        }
        finish();
        controller.error(err);
      }
    },
    cancel() {
      clearTimeout(timer);
      abort.abort();
      outcome = "cancelled";
      finish();
    },
  });
  return new Response(body, { status: res.status, headers: out });
}

// ── build ─────────────────────────────────────────────────────────────────────

let buildsRunning = 0;
const MAX_BUILDS = Number(Deno.env.get("FN_MAX_BUILDS") ?? 2);

async function build(req: Request): Promise<Response> {
  if (buildsRunning >= MAX_BUILDS) return relay(429, "rate_limited", "Too many builds are running; try again shortly.");
  const entrypoint = req.headers.get("x-bf-entrypoint") ?? "index.ts";
  const source = new Uint8Array(await req.arrayBuffer());
  if (source.length > 16 * 1024 * 1024) return relay(413, "payload_too_large", "The source archive is too large.");
  buildsRunning++;
  try {
    await Deno.mkdir(BUILD_WORK, { recursive: true, mode: 0o700 });
    await Deno.mkdir(DENO_DIR_BUILD, { recursive: true, mode: 0o700 });
    const proxyUrl = req.headers.get("x-bf-build-proxy") || BUILD_PROXY || undefined;
    const out = await buildFunction({ source, entrypoint, proxyUrl, denoDir: DENO_DIR_BUILD, workRoot: BUILD_WORK, timeoutMs: BUILD_TIMEOUT_MS, registryHosts: BUILD_HOSTS.length ? BUILD_HOSTS : undefined });
    let b64: string | undefined;
    if (out.bundle) {
      let bin = "";
      for (let i = 0; i < out.bundle.length; i += 0x8000) bin += String.fromCharCode(...out.bundle.subarray(i, i + 0x8000));
      b64 = btoa(bin);
    }
    return Response.json({ status: out.status, log: out.log, bundle: b64 });
  } finally {
    buildsRunning--;
  }
}

// ── server ────────────────────────────────────────────────────────────────────

async function hmacHex(key: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function authorised(req: Request): boolean {
  const got = req.headers.get("x-bf-runtime-token") ?? "";
  if (got.length !== TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ TOKEN.charCodeAt(i);
  return diff === 0;
}

/**
 * Every answer of the runtime itself (a relay error) carries `x-bf-relay-proof` = HMAC(token,
 * "relay.<status>.<invocation id>"). A function holds no token and its x-bf-* headers are dropped, so only the
 * runtime can mark an answer as its own; the router checks the proof before it passes the marker on (HIGH-1).
 */
export async function handle(req: Request): Promise<Response> {
  const res = await route(req);
  if (res.headers.get("x-bf-relay-error") === "true") {
    res.headers.set("x-bf-relay-proof", await hmacHex(TOKEN, `relay.${res.status}.${req.headers.get("x-bf-invocation-id") ?? ""}`));
  }
  return res;
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path === "/healthz") return Response.json({ ok: true, functions: fns.size });
  // Which project this runtime serves, proven without anyone sending the token (N9, L2): the router sends a nonce,
  // the runtime answers HMAC(token, "identity." + nonce). A runtime of another project cannot answer it.
  if (path === "/v1/identity" && req.method === "GET") {
    const nonce = req.headers.get("x-bf-challenge") ?? "";
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return relay(400, "bad_request", "x-bf-challenge is required.");
    return Response.json({ project: ONLY_PROJECT || null, build: BUILD_ONLY, proof: await hmacHex(TOKEN, `identity.${nonce}`) });
  }
  if (!authorised(req)) return relay(401, "unauthorized", "Runtime token required.");
  if (path === "/v1/build" && req.method === "POST") {
    return NO_BUILD ? relay(403, "forbidden", "This runtime does not build.") : build(req);
  }
  if (BUILD_ONLY) return relay(403, "forbidden", "This runtime only builds.");
  const named = /^\/v1\/(?:fn|invoke)\/([^/]+)/.exec(path)?.[1];
  if (ONLY_PROJECT && named !== undefined && named !== ONLY_PROJECT) return relay(403, "forbidden", "This runtime serves another project.");

  let m = /^\/v1\/fn\/([^/]+)\/([^/]+)$/.exec(path);
  if (m && req.method === "PUT") {
    if (!SAFE_ID.test(m[1]) || !SAFE_ID.test(m[2])) return relay(400, "bad_request", "Invalid project or function.");
    let body: LoadBody;
    try {
      body = await req.json();
    } catch {
      return relay(400, "bad_request", "JSON body required.");
    }
    return load(m[1], m[2], body);
  }
  m = /^\/v1\/fn\/([^/]+)$/.exec(path);
  if (m && req.method === "DELETE") {
    for (const fn of allFns()) if (fn.project === m[1]) await unloadFn(fn);
    projectActive.delete(m[1]);
    projectLimit.delete(m[1]);
    return Response.json({ unloaded: true });
  }
  m = /^\/v1\/invoke\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
  if (m) {
    if (!SAFE_ID.test(m[1]) || !SAFE_ID.test(m[2])) return relay(400, "bad_request", "Invalid project or function.");
    return invoke(req, m[1], m[2], m[3] ?? "", url.search);
  }
  if (path === "/v1/debug/sink" && req.method === "GET" && Deno.env.get("FN_DEBUG_SINK") === "1") {
    return Response.json(debugSink.splice(0));
  }
  return relay(404, "not_found", "Not found.");
}

if (import.meta.main) {
  await Deno.mkdir(WORK, { recursive: true });
  Deno.serve({ port: PORT, hostname: HOST, onListen: ({ hostname, port }) => console.log(`fn-runtime listening on ${hostname}:${port}`) }, handle);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    // Calls in flight get a moment to end, then every function gets its shutdown signal and grace (Stage 13/15).
    // (The pod's termination window is 12 s: 2 s for calls, the functions' 5 s grace, then the log flush.)
    const until = Date.now() + 2_000;
    while (allFns().some((f) => f.calls.size > 0) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    await Promise.all(allFns().map((f) => stop(f, "shutdown")));
    await flushSink();
    Deno.exit(0);
  };
  Deno.addSignalListener("SIGTERM", shutdown);
  Deno.addSignalListener("SIGINT", shutdown);
}
