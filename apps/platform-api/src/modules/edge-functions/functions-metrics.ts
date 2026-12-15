import type { MetricsService } from '../health/metrics.service';

/**
 * Prometheus series of the Functions gateway (Stage 10). Labels are small fixed sets on purpose: no project,
 * function or team id ever becomes a label (one series per tenant would be unbounded and would publish the
 * tenant list to the monitoring system).
 */

/** Relay codes a series may carry; anything else is counted as `other`. */
const KNOWN_CODES = new Set([
  'function_not_found',
  'functions_disabled',
  'unauthorized',
  'forbidden',
  'bad_request',
  'payload_too_large',
  'rate_limited',
  'quota_exceeded',
  'team_capacity',
  'function_crashed',
  'runtime_unavailable',
  'function_timeout',
  'response_too_large',
]);

/** Call durations: a cold start takes seconds, a warm call milliseconds, the wall clock is 150 s. */
export const FUNCTION_DURATION_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 150];

export type FunctionTrigger = 'http' | 'cron';

export function relayCodeLabel(code: string): string {
  return KNOWN_CODES.has(code) ? code : 'other';
}

/** One finished call: count, duration, and a capacity refusal when the platform said no for lack of room. */
export function recordFunctionCall(
  metrics: MetricsService | undefined,
  trigger: FunctionTrigger,
  status: string,
  durationMs: number,
): void {
  if (!metrics) return;
  const t = trigger === 'cron' ? 'cron' : 'http';
  const s = ['ok', 'error', 'timeout', 'crashed', 'rejected'].includes(status) ? status : 'other';
  metrics.addCounter('basefyio_functions_calls_total', 'Function calls through the gateway, by trigger and outcome.', `trigger="${t}",status="${s}"`);
  metrics.observeHistogram(
    'basefyio_functions_call_duration_seconds',
    'Function call duration at the gateway (relay included), by trigger and outcome.',
    `trigger="${t}",status="${s}"`,
    Math.max(0, durationMs) / 1000,
    FUNCTION_DURATION_BUCKETS,
  );
}

/** A relay answer (the gateway's own or one the runtime proved). */
export function recordRelayError(metrics: MetricsService | undefined, status: number, code: string): void {
  if (!metrics) return;
  const c = relayCodeLabel(code);
  metrics.addCounter('basefyio_functions_relay_errors_total', 'Relay answers of the Functions gateway, by machine code.', `code="${c}"`);
  if (status === 429 || status === 503) {
    // 429 rate_limited / team_capacity / quota_exceeded, 503 runtime_unavailable: the platform had no room.
    if (c === 'quota_exceeded') return; // a plan limit, not capacity
    metrics.addCounter(
      'basefyio_functions_capacity_refusals_total',
      'Calls refused for lack of room (gateway pool, team sandboxes, runtime), by status and code.',
      `status="${status}",code="${c}"`,
    );
  }
}

/** The runtime started a sandbox (or reloaded the function) for this call. */
export function recordColdStart(metrics: MetricsService | undefined, trigger: FunctionTrigger): void {
  metrics?.addCounter('basefyio_functions_cold_starts_total', 'Calls that waited for a function to load, by trigger.', `trigger="${trigger === 'cron' ? 'cron' : 'http'}"`);
}
