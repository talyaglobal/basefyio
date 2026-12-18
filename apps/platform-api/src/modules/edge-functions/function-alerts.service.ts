import { BadRequestException, HttpException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { createHmac, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { escapeHtml } from '../email/html-to-text';
import { decryptRequired, encryptRequired, isEncryptionEnabled } from '../../common/crypto/field-crypto';
import { pinnedLookup, resolveSafeUrl } from '../flows/flow-url-guard';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { FunctionInvocationsService } from './function-invocations.service';

/** Error-rate window and cadence (Stage 18): every 5 minutes, over the last 15. */
export const ERROR_WINDOW_MINUTES = 15;
export const MAX_ALERT_EMAILS = 5;
const WEBHOOK_TIMEOUT_MS = 10_000;
/** One failed-schedule alert per schedule per hour; a firing error-rate state is kept at most a week. */
const SCHEDULE_ALERT_GAP_SECONDS = 3600;
const FIRING_TTL_SECONDS = 7 * 86_400;
const FIRING_SET = 'fn:alert:err:firing';
/** Test alerts one project may send per hour. */
const TESTS_PER_HOUR = 10;
/** Test alerts one account may send per hour, across all its projects. */
export const TESTS_PER_USER_HOUR = 20;

export type FunctionAlertType = 'function.error_rate' | 'function.error_rate_resolved' | 'function.schedule_failed' | 'function.quota' | 'test';

export interface AlertSettingsView {
  notifyOwners: boolean;
  emails: string[];
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  errorRate: { enabled: boolean; thresholdPct: number; minCalls: number };
  failedSchedules: boolean;
  quota: boolean;
  updatedAt: string | null;
}

interface SettingsRow {
  notifyOwners: boolean;
  emails: string[];
  webhookUrl: string | null;
  webhookSecretEnc: string | null;
  errorRateEnabled: boolean;
  errorRatePct: number;
  errorMinCalls: number;
  failedSchedules: boolean;
  quota: boolean;
  updatedAt: Date | null;
}

export const DEFAULT_ALERT_SETTINGS: SettingsRow = {
  notifyOwners: true,
  emails: [],
  webhookUrl: null,
  webhookSecretEnc: null,
  errorRateEnabled: true,
  errorRatePct: 10,
  errorMinCalls: 20,
  failedSchedules: true,
  quota: true,
  updatedAt: null,
};

export interface AlertEvent {
  type: FunctionAlertType;
  projectId: string;
  fn: string | null;
  subject: string;
  /** Plain sentences for the mail; each is escaped. */
  lines: string[];
  details: Record<string, unknown>;
}

const EMAIL_RE = /^[^\s@,;<>"]{1,64}@[^\s@,;<>"]{1,253}\.[A-Za-z]{2,}$/;

function bad(code: string, message: string): BadRequestException {
  return new BadRequestException({ statusCode: 400, code, message });
}

function view(r: SettingsRow): AlertSettingsView {
  return {
    notifyOwners: r.notifyOwners,
    emails: [...r.emails],
    webhookUrl: r.webhookUrl,
    webhookSecretSet: !!r.webhookSecretEnc,
    errorRate: { enabled: r.errorRateEnabled, thresholdPct: r.errorRatePct, minCalls: r.errorMinCalls },
    failedSchedules: r.failedSchedules,
    quota: r.quota,
    updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
  };
}

/** Validate the extra addresses: at most MAX_ALERT_EMAILS, lower-cased, without repeats. */
export function parseAlertEmails(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw bad('INVALID_EMAIL', 'emails must be a list of addresses.');
  const out: string[] = [];
  for (const e of raw) {
    const v = typeof e === 'string' ? e.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(v)) throw bad('INVALID_EMAIL', `${typeof e === 'string' ? JSON.stringify(e.slice(0, 80)) : 'An entry'} is not an email address.`);
    if (!out.includes(v)) out.push(v);
  }
  if (out.length > MAX_ALERT_EMAILS) throw bad('INVALID_EMAIL', `At most ${MAX_ALERT_EMAILS} extra addresses.`);
  return out;
}

/** Shape check of a webhook URL (the address check happens on save and again on every send). */
export function checkWebhookUrl(raw: unknown): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 2000) throw bad('INVALID_WEBHOOK_URL', 'webhookUrl must be an https URL.');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad('INVALID_WEBHOOK_URL', 'webhookUrl must be an https URL.');
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw bad('INVALID_WEBHOOK_URL', 'webhookUrl must be an https URL without credentials in it.');
  return u.toString();
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, the scheme the payment-webhook template checks. */
export function signAlert(secret: string, body: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/** Error-rate state machine with hysteresis: fire at the threshold, resolve below half of it (or with no calls). */
export function errorRateDecision(
  window: { calls: number; serverErrors: number } | undefined,
  settings: { thresholdPct: number; minCalls: number },
  firing: boolean,
): 'fire' | 'resolve' | null {
  const calls = window?.calls ?? 0;
  const errors = window?.serverErrors ?? 0;
  const pct = calls > 0 ? (errors * 100) / calls : 0;
  if (!firing) return calls >= settings.minCalls && pct >= settings.thresholdPct ? 'fire' : null;
  return calls === 0 || pct < settings.thresholdPct / 2 ? 'resolve' : null;
}

/**
 * Alerts of Functions for developers (Stage 18): error rate per function, schedules that failed for good, and the
 * monthly quota (on top of the owners' quota mail of FunctionQuotaAlertsService). Channels: mail to the team owners
 * and up to five extra addresses, and one signed HTTPS webhook per project.
 *
 * Write volume: nothing is written per call. The error rate is read every 5 minutes from the call history through a
 * BRIN index; state lives in the durable Redis (one key per firing function); settings are one row per project.
 */
@Injectable()
export class FunctionAlertsService {
  private readonly logger = new Logger(FunctionAlertsService.name);
  /** Fallback gap for failed-schedule alerts when Redis is not there. */
  private readonly lastScheduleAlert = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly invocations: FunctionInvocationsService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly email?: EmailService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private async row(projectId: string): Promise<SettingsRow> {
    const r = await this.prisma.edgeFunctionAlertSettings.findUnique({ where: { projectId } });
    return (r as SettingsRow | null) ?? { ...DEFAULT_ALERT_SETTINGS };
  }

  // ── settings ────────────────────────────────────────────────────────────

  async settings(projectId: string, userId: string | undefined): Promise<AlertSettingsView> {
    await this.open(projectId, userId, false);
    return view(await this.row(projectId));
  }

  async update(projectId: string, body: any, userId: string | undefined): Promise<AlertSettingsView & { webhookSecret?: string }> {
    await this.open(projectId, userId, true);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Send a JSON object.');
    const cur = await this.row(projectId);
    const next: SettingsRow = { ...cur };
    const bool = (v: unknown, name: string) => {
      if (typeof v !== 'boolean') throw new BadRequestException(`${name} must be true or false.`);
      return v;
    };
    if (body.notifyOwners !== undefined) next.notifyOwners = bool(body.notifyOwners, 'notifyOwners');
    if (body.failedSchedules !== undefined) next.failedSchedules = bool(body.failedSchedules, 'failedSchedules');
    if (body.quota !== undefined) next.quota = bool(body.quota, 'quota');
    if (body.emails !== undefined) next.emails = parseAlertEmails(body.emails);
    if (body.errorRate !== undefined) {
      const e = body.errorRate;
      if (!e || typeof e !== 'object') throw bad('INVALID_THRESHOLD', 'errorRate must be an object.');
      if (e.enabled !== undefined) next.errorRateEnabled = bool(e.enabled, 'errorRate.enabled');
      if (e.thresholdPct !== undefined) {
        if (!Number.isInteger(e.thresholdPct) || e.thresholdPct < 1 || e.thresholdPct > 100) throw bad('INVALID_THRESHOLD', 'errorRate.thresholdPct must be a whole number from 1 to 100.');
        next.errorRatePct = e.thresholdPct;
      }
      if (e.minCalls !== undefined) {
        if (!Number.isInteger(e.minCalls) || e.minCalls < 1 || e.minCalls > 10_000) throw bad('INVALID_THRESHOLD', 'errorRate.minCalls must be a whole number from 1 to 10000.');
        next.errorMinCalls = e.minCalls;
      }
    }
    let webhookSecret: string | undefined;
    if (body.webhookUrl !== undefined) {
      const url = checkWebhookUrl(body.webhookUrl);
      if (url) {
        try {
          await resolveSafeUrl(url);
        } catch {
          throw bad('INVALID_WEBHOOK_URL', 'The webhook host must resolve to a public address.');
        }
      }
      if (url !== cur.webhookUrl) {
        next.webhookUrl = url;
        if (url) {
          webhookSecret = this.newSecret();
          next.webhookSecretEnc = encryptRequired(webhookSecret);
        } else {
          next.webhookSecretEnc = null;
        }
      }
    }
    const data = {
      notifyOwners: next.notifyOwners,
      emails: next.emails,
      webhookUrl: next.webhookUrl,
      webhookSecretEnc: next.webhookSecretEnc,
      errorRateEnabled: next.errorRateEnabled,
      errorRatePct: next.errorRatePct,
      errorMinCalls: next.errorMinCalls,
      failedSchedules: next.failedSchedules,
      quota: next.quota,
      updatedBy: userId ?? null,
    };
    const saved = (await this.prisma.edgeFunctionAlertSettings.upsert({ where: { projectId }, create: { projectId, ...data }, update: data })) as SettingsRow;
    return { ...view(saved), ...(webhookSecret ? { webhookSecret } : {}) };
  }

  async rotateSecret(projectId: string, userId: string | undefined): Promise<{ webhookSecret: string }> {
    await this.open(projectId, userId, true);
    const cur = await this.row(projectId);
    if (!cur.webhookUrl) throw bad('NO_WEBHOOK', 'Set a webhook URL first.');
    const webhookSecret = this.newSecret();
    await this.prisma.edgeFunctionAlertSettings.update({ where: { projectId }, data: { webhookSecretEnc: encryptRequired(webhookSecret), updatedBy: userId ?? null } });
    return { webhookSecret };
  }

  /** Sends a test alert to every configured channel; at most TESTS_PER_HOUR per project. */
  async test(projectId: string, userId: string | undefined): Promise<{ emails: number; webhook: { status: number | null; error: string | null } | null }> {
    await this.open(projectId, userId, true);
    if (this.redis) {
      const hour = new Date().toISOString().slice(0, 13);
      const count = async (key: string) => {
        const n = await this.redis!.durable().incrby(key, 1).catch(() => 1);
        if (n === 1) await this.redis!.durable().expire(key, 3600).catch(() => undefined);
        return n;
      };
      if ((await count(`fn:alert:test:${projectId}:${hour}`)) > TESTS_PER_HOUR) {
        throw new HttpException({ statusCode: 429, code: 'TOO_MANY_TESTS', message: `At most ${TESTS_PER_HOUR} test alerts an hour.` }, 429);
      }
      // The same account cannot multiply the hourly limit by spreading tests over many projects.
      if (userId && (await count(`fn:alert:test:user:${userId}:${hour}`)) > TESTS_PER_USER_HOUR) {
        throw new HttpException({ statusCode: 429, code: 'TOO_MANY_TESTS', message: `At most ${TESTS_PER_USER_HOUR} test alerts an hour for one account.` }, 429);
      }
    }
    const settings = await this.row(projectId);
    return this.deliver(
      {
        type: 'test',
        projectId,
        fn: null,
        subject: 'Test alert from basefyio Functions',
        lines: ['This is a test of the alert settings of this project. Nothing is wrong.'],
        details: {},
      },
      settings,
    );
  }

  private newSecret(): string {
    if (!isEncryptionEnabled()) {
      throw new ServiceUnavailableException({ statusCode: 503, code: 'FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE', message: 'The server cannot store a signing secret right now.' });
    }
    return `whsec_${randomBytes(24).toString('hex')}`;
  }

  // ── triggers ────────────────────────────────────────────────────────────

  /** Every 5 minutes on the leader: error rate per function over the last 15 minutes, fire once, resolve once. */
  @Cron('*/5 * * * *')
  async checkErrorRates(): Promise<{ fired: number; resolved: number }> {
    if (!this.gates.serverEnabled() || !this.redis) return { fired: 0, resolved: 0 };
    const store = this.redis.durable();
    const windows = await this.invocations.errorWindow(ERROR_WINDOW_MINUTES);
    const firing = new Set<string>(await this.redis.getDurableClient().smembers(FIRING_SET).catch(() => [] as string[]));
    const byKey = new Map(windows.map((w) => [`${w.projectId}|${w.slug}`, w]));
    const candidates = new Set<string>([...firing, ...windows.filter((w) => w.serverErrors > 0).map((w) => `${w.projectId}|${w.slug}`)]);
    if (candidates.size === 0) return { fired: 0, resolved: 0 };
    const projectIds = [...new Set([...candidates].map((k) => k.split('|')[0]))];
    const rows = (await this.prisma.edgeFunctionAlertSettings.findMany({ where: { projectId: { in: projectIds } } })) as Array<SettingsRow & { projectId: string }>;
    const settingsOf = new Map(rows.map((r) => [r.projectId, r as SettingsRow]));
    let fired = 0;
    let resolved = 0;
    for (const key of candidates) {
      const [projectId, slug] = key.split('|');
      const s = settingsOf.get(projectId) ?? DEFAULT_ALERT_SETTINGS;
      const isFiring = firing.has(key);
      const w = byKey.get(key);
      const decision = s.errorRateEnabled ? errorRateDecision(w, { thresholdPct: s.errorRatePct, minCalls: s.errorMinCalls }, isFiring) : isFiring ? 'resolve' : null;
      try {
        if (decision === 'fire') {
          await this.redis.getDurableClient().sadd(FIRING_SET, key);
          await store.expire(FIRING_SET, FIRING_TTL_SECONDS).catch(() => undefined);
          const pct = Math.round(((w?.serverErrors ?? 0) * 1000) / Math.max(1, w?.calls ?? 1)) / 10;
          await this.deliver(
            {
              type: 'function.error_rate',
              projectId,
              fn: slug,
              subject: `Function ${slug} is failing: ${pct}% errors`,
              lines: [
                `${w?.serverErrors ?? 0} of ${w?.calls ?? 0} calls to the function ${slug} failed in the last ${ERROR_WINDOW_MINUTES} minutes (${pct}%; the alert threshold is ${s.errorRatePct}%).`,
                'Failures are 5xx answers, timeouts and crashes. The function page shows its logs, calls and metrics.',
                'You get one more message when the error rate falls again.',
              ],
              details: { calls: w?.calls ?? 0, serverErrors: w?.serverErrors ?? 0, errorRatePct: pct, thresholdPct: s.errorRatePct, windowMinutes: ERROR_WINDOW_MINUTES },
            },
            s,
          );
          fired++;
        } else if (decision === 'resolve') {
          await this.redis.getDurableClient().srem(FIRING_SET, key);
          if (s.errorRateEnabled) {
            await this.deliver(
              {
                type: 'function.error_rate_resolved',
                projectId,
                fn: slug,
                subject: `Function ${slug} recovered`,
                lines: [`The error rate of the function ${slug} is back below ${s.errorRatePct / 2}% over the last ${ERROR_WINDOW_MINUTES} minutes (${w?.serverErrors ?? 0} of ${w?.calls ?? 0} calls failed).`],
                details: { calls: w?.calls ?? 0, serverErrors: w?.serverErrors ?? 0, thresholdPct: s.errorRatePct, windowMinutes: ERROR_WINDOW_MINUTES },
              },
              s,
            );
          }
          resolved++;
        }
      } catch (err: any) {
        this.logger.warn(`Function error-rate alert for ${key} failed: ${err?.message ?? err}`);
      }
    }
    return { fired, resolved };
  }

  /** A schedule run that failed after its last retry; one alert per schedule per hour. */
  async scheduleFailed(e: { projectId: string; functionId: string; scheduleId: string; status: string; httpStatus: number | null; error: string | null; attempts: number }): Promise<boolean> {
    const s = await this.row(e.projectId);
    if (!s.failedSchedules) return false;
    if (!(await this.firstInGap(`fn:alert:sched:${e.scheduleId}`, SCHEDULE_ALERT_GAP_SECONDS))) return false;
    const fn = await this.prisma.edgeFunction.findFirst({ where: { id: e.functionId, projectId: e.projectId }, select: { slug: true } });
    const slug = fn?.slug ?? 'unknown';
    const sched = await this.prisma.edgeFunctionSchedule.findFirst({ where: { id: e.scheduleId, projectId: e.projectId }, select: { cron: true, timezone: true } });
    const when = sched ? `${sched.cron} (${sched.timezone ?? 'UTC'})` : e.scheduleId;
    await this.deliver(
      {
        type: 'function.schedule_failed',
        projectId: e.projectId,
        fn: slug,
        subject: `Scheduled run of ${slug} failed`,
        lines: [
          `The schedule ${when} of the function ${slug} failed after ${e.attempts} attempt${e.attempts === 1 ? '' : 's'}: ${e.error ?? e.status}.`,
          'Further failures of this schedule within the hour are not mailed again. The schedule keeps running at its next slot.',
        ],
        details: { scheduleId: e.scheduleId, status: e.status, httpStatus: e.httpStatus, error: e.error, attempts: e.attempts },
      },
      s,
    );
    return true;
  }

  /**
   * The quota threshold for the extra addresses and the webhook (the owners get the plan-usage mail from
   * FunctionQuotaAlertsService). Returns how many deliveries reached someone.
   */
  async quota(projectId: string, threshold: 80 | 100, used: number, limit: number): Promise<number> {
    const s = await this.row(projectId);
    if (!s.quota) return 0;
    const out = await this.deliver(
      {
        type: 'function.quota',
        projectId,
        fn: null,
        subject: threshold >= 100 ? 'Function calls stopped: monthly limit reached' : 'Function calls at 80% of the monthly limit',
        lines: [
          `This project has used ${Math.min(used, limit).toLocaleString('en-US')} of its ${limit.toLocaleString('en-US')} function calls this month (${threshold}%).`,
          threshold >= 100
            ? 'Calls are refused (HTTP 429, quota_exceeded) until the counter resets on the 1st of next month (UTC) or the plan is upgraded. Nothing is billed for Functions.'
            : 'Nothing changes yet. At 100%, calls are refused until the counter resets on the 1st of next month (UTC).',
        ],
        details: { threshold, used, limit },
      },
      { ...s, notifyOwners: false },
    );
    return out.emails + (out.webhook && out.webhook.status !== null && out.webhook.status < 300 ? 1 : 0);
  }

  private async firstInGap(key: string, seconds: number): Promise<boolean> {
    if (this.redis) {
      try {
        const ok = await this.redis.getDurableClient().set(key, '1', 'EX', seconds, 'NX');
        return ok === 'OK';
      } catch {
        /* fall back to the process */
      }
    }
    const now = Date.now();
    const last = this.lastScheduleAlert.get(key) ?? 0;
    if (now - last < seconds * 1000) return false;
    this.lastScheduleAlert.set(key, now);
    return true;
  }

  // ── delivery ────────────────────────────────────────────────────────────

  async deliver(event: AlertEvent, s: SettingsRow): Promise<{ emails: number; webhook: { status: number | null; error: string | null } | null }> {
    const project = await this.prisma.project.findFirst({ where: { id: event.projectId }, select: { name: true, teamId: true } });
    const projectName = project?.name ?? event.projectId;
    const to = new Set<string>(s.emails);
    if (s.notifyOwners && project?.teamId) for (const o of await this.owners(project.teamId)) to.add(o);
    let emails = 0;
    if (this.email && to.size) {
      const html = this.mailHtml(event, projectName);
      for (const address of to) {
        try {
          await this.email.sendRawHtml(address, `[${projectName}] ${event.subject}`, html);
          emails++;
        } catch (err: any) {
          this.logger.warn(`Function alert mail failed: ${err?.message ?? err}`);
        }
      }
    }
    let webhook: { status: number | null; error: string | null } | null = null;
    if (s.webhookUrl && s.webhookSecretEnc) {
      webhook = await this.postWebhook(s.webhookUrl, s.webhookSecretEnc, {
        type: event.type,
        project: { id: event.projectId, name: projectName },
        function: event.fn,
        at: new Date().toISOString(),
        details: event.details,
      });
    }
    return { emails, webhook };
  }

  private mailHtml(event: AlertEvent, projectName: string): string {
    const appUrl = String(this.config?.get<string>('appUrl') ?? '').replace(/\/+$/, '');
    const link = appUrl ? `${appUrl}/dashboard/projects/${encodeURIComponent(event.projectId)}/functions${event.fn ? `/${encodeURIComponent(event.fn)}` : ''}` : '';
    return [
      `<p><strong>${escapeHtml(event.subject)}</strong></p>`,
      `<p>Project: ${escapeHtml(projectName)}</p>`,
      ...event.lines.map((l) => `<p>${escapeHtml(l)}</p>`),
      link ? `<p><a href="${escapeHtml(link)}">Open the function in the dashboard</a></p>` : '',
      '<p style="color:#666">You get this because of the alert settings on the Functions page of the project.</p>',
    ].join('');
  }

  /** POST the event, signed; the address is checked and pinned, redirects are not followed, no retry. */
  async postWebhook(url: string, secretEnc: string, payload: Record<string, unknown>): Promise<{ status: number | null; error: string | null }> {
    let secret: string;
    try {
      secret = decryptRequired(secretEnc);
    } catch {
      return { status: null, error: 'The signing secret cannot be read; rotate it.' };
    }
    const body = JSON.stringify(payload);
    try {
      const pinned = await resolveSafeUrl(url);
      const res = await axios.request({
        method: 'POST',
        url,
        data: body,
        headers: { 'content-type': 'application/json', 'user-agent': 'basefyio-alerts/1', 'x-basefyio-signature': signAlert(secret, body) },
        timeout: WEBHOOK_TIMEOUT_MS,
        maxRedirects: 0,
        lookup: pinnedLookup(pinned) as any,
        proxy: false,
        maxContentLength: 64 * 1024,
        responseType: 'text',
        transformResponse: [(d: unknown) => d],
        validateStatus: () => true,
      });
      return { status: res.status, error: res.status >= 300 ? `HTTP ${res.status}` : null };
    } catch (err: any) {
      return { status: null, error: String(err?.message ?? err).slice(0, 200) };
    }
  }

  private async owners(teamId: string): Promise<string[]> {
    const members = (await this.prisma.teamMember.findMany({ where: { teamId, role: 'OWNER' }, select: { user: { select: { email: true } } } })) as Array<{ user?: { email?: string | null } }>;
    const out = new Set<string>();
    for (const m of members) {
      const e = m.user?.email?.trim().toLowerCase();
      if (e) out.add(e);
    }
    return [...out];
  }
}
