/**
 * Prometheus series of the function router (Stage 10), written by hand like the API's (no dependency). Labels are
 * small fixed sets: no project, function or team id is ever a label. Counters live in memory and reset when the
 * process restarts; each replica is scraped on its own.
 */

/** Relay codes the router itself answers with; anything else is `other`. */
const CODES = new Set([
  'unauthorized',
  'bad_request',
  'payload_too_large',
  'not_found',
  'team_capacity',
  'runtime_unavailable',
  'function_timeout',
  'router_error',
]);

export const DURATION_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 150];

export class RouterMetrics {
  private readonly counters = new Map<string, { help: string; samples: Map<string, number> }>();
  private readonly duration = new Map<string, { counts: number[]; sum: number; count: number }>();
  private readonly startedAt = Date.now();

  private add(name: string, help: string, labels: string, by = 1) {
    let c = this.counters.get(name);
    if (!c) {
      c = { help, samples: new Map() };
      this.counters.set(name, c);
    }
    c.samples.set(labels, (c.samples.get(labels) ?? 0) + by);
  }

  /** One invocation relayed (or refused) by the router: status class, duration, cold start. */
  call(status: number, ms: number, cold: boolean) {
    const cls = `${Math.floor(status / 100)}xx`;
    this.add('basefyio_fn_router_calls_total', 'Invocations relayed by the router, by status class.', `status_class="${cls}"`);
    let h = this.duration.get(cls);
    if (!h) {
      h = { counts: new Array(DURATION_BUCKETS.length).fill(0), sum: 0, count: 0 };
      this.duration.set(cls, h);
    }
    const s = Math.max(0, ms) / 1000;
    DURATION_BUCKETS.forEach((le, i) => {
      if (s <= le) h!.counts[i] += 1;
    });
    h.sum += s;
    h.count += 1;
    if (cold) this.add('basefyio_fn_router_cold_starts_total', 'Invocations the runtime answered after loading the function.', '');
  }

  /** A relay answer of the router itself. 429 and 503 of the driver also count as capacity refusals. */
  relay(status: number, code: string, capacity = false) {
    const c = CODES.has(code) ? code : 'other';
    this.add('basefyio_fn_router_relay_errors_total', "The router's own relay answers, by code.", `code="${c}"`);
    if (capacity) {
      this.add('basefyio_fn_router_capacity_refusals_total', 'Sandboxes or builds refused for lack of room, by status.', `status="${status}"`);
    }
  }

  render(pods: { sandbox: number; build: number } | null): string {
    const out: string[] = [];
    out.push('# HELP basefyio_fn_router_uptime_seconds Seconds since this router started.');
    out.push('# TYPE basefyio_fn_router_uptime_seconds gauge');
    out.push(`basefyio_fn_router_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1000)}`);
    if (pods) {
      out.push('# HELP basefyio_fn_router_pods Function pods in the sandbox namespace at the last sweep, by role (cluster-wide).');
      out.push('# TYPE basefyio_fn_router_pods gauge');
      out.push(`basefyio_fn_router_pods{role="sandbox"} ${pods.sandbox}`);
      out.push(`basefyio_fn_router_pods{role="build"} ${pods.build}`);
    }
    for (const [name, c] of this.counters) {
      out.push(`# HELP ${name} ${c.help}`);
      out.push(`# TYPE ${name} counter`);
      for (const [labels, v] of c.samples) out.push(labels ? `${name}{${labels}} ${v}` : `${name} ${v}`);
    }
    if (this.duration.size) {
      const name = 'basefyio_fn_router_call_duration_seconds';
      out.push(`# HELP ${name} Invocation duration at the router (sandbox start included), by status class.`);
      out.push(`# TYPE ${name} histogram`);
      for (const [cls, h] of this.duration) {
        const base = `status_class="${cls}"`;
        DURATION_BUCKETS.forEach((le, i) => out.push(`${name}_bucket{${base},le="${le}"} ${h.counts[i]}`));
        out.push(`${name}_bucket{${base},le="+Inf"} ${h.count}`);
        out.push(`${name}_sum{${base}} ${h.sum.toFixed(6)}`);
        out.push(`${name}_count{${base}} ${h.count}`);
      }
    }
    return out.join('\n') + '\n';
  }
}
