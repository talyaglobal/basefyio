import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { MetricsService } from '../health/metrics.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { FUNCTION_SLUG_RE } from './edge-functions.constants';

/** Two failing runs in a row raise the alert: one network blip or one cold start does not page anyone. */
const FAILING_RUNS_BEFORE_ALERT = 2;
/** A canary answers in well under a second warm and a few seconds cold; past this the run fails. */
const PROBE_TIMEOUT_MS = 30_000;
export const FUNCTIONS_PROBE_ALERT = 'functions_probe_failed';

export interface FunctionsProbeConfig {
  projectId: string;
  slug: string;
  key: string;
  /** Origin the probe calls, e.g. https://api.basefyio.com. */
  origin: string;
}

/** The probe's settings from the environment, or null when any is missing or malformed (then the probe is off). */
export function probeConfig(env: Record<string, string | undefined>, publicApiUrl: string | undefined): FunctionsProbeConfig | null {
  const projectId = (env.FUNCTIONS_PROBE_PROJECT_ID ?? '').trim();
  const slug = (env.FUNCTIONS_PROBE_FUNCTION ?? '').trim();
  const key = (env.FUNCTIONS_PROBE_KEY ?? '').trim();
  if (!projectId || !slug || !key) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId) || !FUNCTION_SLUG_RE.test(slug)) return null;
  let origin: string;
  try {
    origin = new URL((env.FUNCTIONS_PROBE_URL ?? '').trim() || publicApiUrl || '').origin;
  } catch {
    return null;
  }
  if (!/^https?:\/\//.test(origin)) return null;
  return { projectId, slug, key, origin };
}

/**
 * The Functions canary (Stage 10), on the model of the payment probe: every 5 minutes it calls one function of an
 * internal project through the public gateway path (ingress, API, router, sandbox and back) with that project's
 * key, and raises the critical alert `functions_probe_failed` after two failing runs in a row; the first passing
 * run clears it. Leader-only like every `@Cron` (CronLeaderService).
 *
 * Off (a no-op) unless FUNCTIONS_PROBE_PROJECT_ID, FUNCTIONS_PROBE_FUNCTION and FUNCTIONS_PROBE_KEY are set and all
 * four Functions gates are open for that project, so a server with Functions switched off never alerts. The key is
 * sent only as the `apikey` header of the call and never appears in a log line, an alert or a metric.
 */
@Injectable()
export class FunctionsProbeService {
  private readonly logger = new Logger(FunctionsProbeService.name);
  private failingRuns = 0;
  /** True until the first passing run after start: then any alert left by an earlier process is cleared. */
  private clearPending = true;
  /** Replaced by the tests. */
  fetchImpl: typeof fetch = (input, init) => fetch(input, init);

  constructor(
    private readonly config: ConfigService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly alerts: PlatformAlertsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  private settings(): FunctionsProbeConfig | null {
    return probeConfig(
      {
        FUNCTIONS_PROBE_PROJECT_ID: this.config.get<string>('FUNCTIONS_PROBE_PROJECT_ID') ?? process.env.FUNCTIONS_PROBE_PROJECT_ID,
        FUNCTIONS_PROBE_FUNCTION: this.config.get<string>('FUNCTIONS_PROBE_FUNCTION') ?? process.env.FUNCTIONS_PROBE_FUNCTION,
        FUNCTIONS_PROBE_KEY: this.config.get<string>('FUNCTIONS_PROBE_KEY') ?? process.env.FUNCTIONS_PROBE_KEY,
        FUNCTIONS_PROBE_URL: this.config.get<string>('FUNCTIONS_PROBE_URL') ?? process.env.FUNCTIONS_PROBE_URL,
      },
      this.config.get<string>('publicApiUrl'),
    );
  }

  /** Returns the problem of this run, null when it passed, or 'skipped' when the probe is off. */
  @Cron('*/5 * * * *')
  async run(): Promise<string | null | 'skipped'> {
    const cfg = this.settings();
    if (!cfg) return 'skipped';
    let open: boolean;
    try {
      open = (await this.gates.evaluate(cfg.projectId)).available;
    } catch {
      open = false; // the gates could not be read: no verdict on Functions from this run
    }
    if (!open) {
      this.failingRuns = 0;
      return 'skipped';
    }

    const started = Date.now();
    const problem = await this.call(cfg);
    this.metrics?.setGauge('basefyio_functions_probe_ok', 'Last Functions canary run: 1 passed, 0 failed.', '', problem ? 0 : 1);
    this.metrics?.setGauge('basefyio_functions_probe_duration_seconds', 'Duration of the last Functions canary call.', '', (Date.now() - started) / 1000);

    if (!problem) {
      if (this.failingRuns >= FAILING_RUNS_BEFORE_ALERT || this.clearPending) {
        await this.alerts.resolve(FUNCTIONS_PROBE_ALERT);
      }
      this.failingRuns = 0;
      this.clearPending = false;
      return null;
    }
    this.failingRuns += 1;
    this.logger.warn(`Functions probe failing (${this.failingRuns}): ${problem}`);
    if (this.failingRuns >= FAILING_RUNS_BEFORE_ALERT) {
      await this.alerts.raise({
        kind: FUNCTIONS_PROBE_ALERT,
        severity: 'critical',
        title: 'Functions are not working: the canary call is failing',
        detail:
          `The canary function "${cfg.slug}" of the internal probe project failed ${this.failingRuns} runs in a row: ${problem}. ` +
          'Customer function calls are likely failing too. Check fn-router, the sandbox pods and the API gateway.',
        metadata: { problem, function: cfg.slug, failingRuns: this.failingRuns },
      });
    }
    return problem;
  }

  /** One call through the public path. The answer is a plain sentence without the key, or null on success. */
  private async call(cfg: FunctionsProbeConfig): Promise<string | null> {
    const url = `${cfg.origin}/api/p/${encodeURIComponent(cfg.projectId)}/functions/v1/${encodeURIComponent(cfg.slug)}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { apikey: cfg.key, 'content-type': 'application/json', 'x-bf-probe': 'functions' },
        body: JSON.stringify({ probe: true }),
        redirect: 'manual',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
    } catch (err: any) {
      const name = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'no answer within 30 s' : 'the gateway could not be reached';
      return name;
    }
    const relay = res.headers.get('x-bf-relay-error') === 'true';
    const code = (res.headers.get('sb-error-code') ?? '').toLowerCase().replace(/[^a-z_]/g, '').slice(0, 64);
    void res.body?.cancel().catch(() => undefined); // never wait on it: the verdict is in the status
    if (res.status >= 200 && res.status < 300 && !relay) return null;
    if (relay) return `HTTP ${res.status} (${code || 'relay error'})`;
    return `HTTP ${res.status}`;
  }
}
