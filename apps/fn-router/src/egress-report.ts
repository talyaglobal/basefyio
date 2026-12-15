/**
 * Egress host log (Stage 19): the proxy counts its decisions per project, host, port and decision, and every
 * interval sends the counts to the API (`POST /api/internal/functions/egress`), signed with the egress key like the
 * router's ingest (fn-wire.ts). Host names and counts only: never paths, headers or bodies.
 *
 * Off unless FN_EGRESS_REPORT_URL is set. A report that fails is dropped (the stdout line stays the record); counts
 * are bounded so a scan of many hosts cannot grow the proxy's memory.
 */
import { sha256Hex, signRequest } from './fn-wire.ts';

export interface EgressReportEntry {
  project: string | null;
  host: string;
  port: number;
  decision: 'allow' | 'deny';
  count: number;
}

export interface EgressReporterOptions {
  url: string;
  key: string;
  intervalMs?: number;
  /** Distinct (project, host, port, decision) keys kept between two reports; past it new keys are counted as dropped. */
  maxKeys?: number;
  fetchImpl?: typeof fetch;
}

export function createEgressReporter(opts: EgressReporterOptions) {
  const counts = new Map<string, EgressReportEntry>();
  const maxKeys = opts.maxKeys ?? 5_000;
  let dropped = 0;
  const doFetch = opts.fetchImpl ?? fetch;

  function note(line: Record<string, unknown>): void {
    const host = typeof line.host === 'string' ? line.host.toLowerCase().slice(0, 253) : '';
    const port = Number(line.port);
    const decision = line.decision === 'allow' ? 'allow' : line.decision === 'deny' ? 'deny' : null;
    if (!host || !Number.isInteger(port) || !decision) return;
    const project = typeof line.project === 'string' ? line.project : null;
    const k = `${project ?? '-'}\t${host}\t${port}\t${decision}`;
    const hit = counts.get(k);
    if (hit) hit.count++;
    else if (counts.size < maxKeys) counts.set(k, { project, host, port, decision, count: 1 });
    else dropped++;
  }

  async function flush(): Promise<{ sent: number; ok: boolean }> {
    if (!counts.size) return { sent: 0, ok: true };
    const entries = [...counts.values()];
    counts.clear();
    if (dropped) {
      process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), kind: 'egress_report', dropped }) + '\n');
      dropped = 0;
    }
    const body = Buffer.from(JSON.stringify({ entries }));
    const url = new URL(opts.url);
    const headers = { 'content-type': 'application/json', ...signRequest(opts.key, 'POST', `${url.pathname}${url.search}`, sha256Hex(body)) };
    try {
      const r = await doFetch(opts.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
      await r.body?.cancel();
      return { sent: entries.length, ok: r.ok };
    } catch {
      return { sent: entries.length, ok: false };
    }
  }

  const timer = setInterval(() => void flush(), opts.intervalMs ?? 60_000);
  timer.unref();
  return { note, flush, stop: () => clearInterval(timer), size: () => counts.size };
}
