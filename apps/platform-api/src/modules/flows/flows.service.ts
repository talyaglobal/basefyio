import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { storable } from '../../common/pg/storable';
import { RedisService } from '../redis/redis.service';
import { SIGNATURE_HEADER, verifyTimestampedSignature, webhookToleranceSeconds } from './flow-webhook-signature';

/** The signature headers a webhook request carried (#316). */
export interface WebhookSignatures {
  /** `x-basefyio-webhook-signature: t=…,v1=…` */
  timestamped?: string;
  /** `x-basefyio-signature: sha256=…` (deprecated: no timestamp, replayable). */
  legacy?: string;
}
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectsService } from '../projects/projects.service';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EntitlementKey } from '../entitlement/entitlement-key';
import { FLOW_QUEUE } from '../queue/queue.module';
import {
  FlowAction,
  FlowDefinitionInput,
  FlowStepResult,
} from './flow.types';
import { assertSafeUrl, pinnedLookup, resolveSafeUrl, SafeAddress } from './flow-url-guard';
import { FlowTemplateContext, renderBody, renderHeaders, renderTemplate } from './flow-template';
import { SqlService } from '../sql/sql.service';
import { ProjectActivityKind, ProjectActivityService } from '../projects/project-activity.service';
import { findForbiddenSqlPattern, findNonReadStatement, nonReadKind } from '../sql/sql-guard';
import { coded } from '../../common/errors/coded';

/** Longest query a sql.read action may hold. */
const MAX_FLOW_SQL_LENGTH = 10_000;
/** Rows a sql.read step fetches and reports. */
const FLOW_SQL_ROW_LIMIT = 100;

/** http.request: inactivity timeout of a step that sets no timeoutMs. */
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
/** Bounds of a step's own timeoutMs: the upper one limits how long a step can hold a worker slot. */
const MIN_HTTP_TIMEOUT_MS = 1_000;
const MAX_HTTP_TIMEOUT_MS = 30_000;
/** A run holds one worker slot until its last action is done. */
const MAX_FLOW_ACTIONS = 100;
/** Runs per page of the run history. */
const DEFAULT_RUNS_PAGE = 50;
const MAX_RUNS_PAGE = 100;

function isHttpTimeout(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= MIN_HTTP_TIMEOUT_MS && (v as number) <= MAX_HTTP_TIMEOUT_MS;
}

/**
 * Header names that may carry secrets, matched case-insensitively anywhere in the name: Authorization,
 * Cookie, apikey, X-Api-Key, X-Access-Token, X-Webhook-Secret and the like. Their values are answered as
 * "***", so a member who can read a flow cannot read the secrets its author typed. When unsure, a name is
 * treated as secret: the cost is only that a changed URL needs the value typed again.
 */
const SENSITIVE_NAME = /auth|token|secret|key|passw|cookie|session|credential|signature/i;
const SENSITIVE_HEADER_PATTERNS = [SENSITIVE_NAME];

function maskHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return headers;
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    masked[k] = SENSITIVE_HEADER_PATTERNS.some(re => re.test(k)) ? '***' : v;
  }
  return masked;
}

/** Mask sensitive headers in every action of a flow's actions array. */
function maskFlowActions(actions: FlowAction[]): FlowAction[] {
  return actions.map(a => ({
    ...a,
    headers: a.type === 'http.request' ? maskHeaders(a.headers) : a.headers,
  }));
}

const RESPONSE_PREVIEW_CHARS = 2000;
/** The most an http.request step reads from a response. */
export const MAX_HTTP_RESPONSE_BYTES = 1024 * 1024;

/** A field or parameter name whose value is a credential, in a response or a request body. */
const SECRET_FIELD = 'token|secret|passw|api[_-]?key|apikey|private[_-]?key|authorization|cookie|session|credential|signature';
const SECRET_JSON_FIELD = new RegExp(
  String.raw`("[^"\\\n]*(?:` + SECRET_FIELD + String.raw`)[^"\\\n]*"\s*:\s*)"(?:[^"\\\n]|\\.)*"`,
  'gi',
);
const SECRET_PARAM = new RegExp(String.raw`\b([\w.-]*(?:` + SECRET_FIELD + String.raw`)[\w.-]*=)[^&\s"'<>]+`, 'gi');
const SECRET_FIELD_NAME = new RegExp(SECRET_FIELD, 'i');
const SECRET_HEADER_LINE = /^([\w-]*(?:auth|token|secret|key|cookie|session)[\w-]*[ \t]*:[ \t]*)\S.*$/gim;
const BEARER = /\b(Bearer|Basic|Token)[ \t]+[\w.~+/=-]{8,}/gi;
const JWT = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g;

/** Values of secret-named fields in a request body (any depth), to be masked where a service echoes them. */
function secretBodyValues(body: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || body === null || typeof body !== 'object') return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (typeof v === 'string' && SECRET_FIELD_NAME.test(k)) out.push(v);
    else if (v && typeof v === 'object') secretBodyValues(v, out, depth + 1);
  }
  return out;
}

/**
 * The start of a response body, kept on the run and shown to every member of the team. Secrets are
 * masked before the text is cut: the values of secret request headers and body fields where the service
 * echoes them, and credentials the service itself answers with (token or password fields, Bearer and
 * Basic values, JWTs, Set-Cookie lines).
 */
export function responsePreview(data: unknown, sent?: Record<string, string>, sentBody?: unknown): string | undefined {
  if (data === undefined || data === null || data === '') return undefined;
  let text = typeof data === 'string' ? data : JSON.stringify(data);
  // Masking only ever shortens a value to "***", so a bounded slice is enough for the preview.
  text = text.slice(0, RESPONSE_PREVIEW_CHARS * 8);
  const echoed = [
    ...Object.entries(sent ?? {})
      .filter(([name]) => SENSITIVE_NAME.test(name))
      .map(([, value]) => String(value)),
    ...secretBodyValues(sentBody),
  ];
  for (const value of echoed) {
    // The whole value, and each long part of it: "Bearer <token>" may be echoed as the token alone.
    for (const part of [value, ...value.split(/[\s;=]+/).filter((p) => p.length >= 8)]) {
      if (part.length >= 4) text = text.split(part).join('***');
    }
  }
  text = text
    .replace(SECRET_JSON_FIELD, '$1"***"')
    .replace(SECRET_PARAM, '$1***')
    .replace(SECRET_HEADER_LINE, '$1***')
    .replace(BEARER, '$1 ***')
    .replace(JWT, '***');
  return text.length > RESPONSE_PREVIEW_CHARS ? `${text.slice(0, RESPONSE_PREVIEW_CHARS - 1)}…` : text;
}

/**
 * An update sends back what a read returned, where sensitive header values are "***". Put the stored
 * value back instead of saving the mask, but only for a request to exactly the same URL: with any
 * other URL the secret would be sent somewhere its author never chose, so it has to be typed again.
 */
export function restoreMaskedHeaders(next: FlowAction[], stored: FlowAction[]): FlowAction[] {
  return next.map((a, index) => {
    if (a?.type !== 'http.request' || !a.headers || typeof a.headers !== 'object') return a;
    const headers: Record<string, string> = { ...a.headers };
    for (const [name, value] of Object.entries(headers)) {
      if (value !== '***' || !SENSITIVE_HEADER_PATTERNS.some((re) => re.test(name))) continue;
      const valueIn = (s?: FlowAction): string | undefined => {
        if (s?.type !== 'http.request' || String(s.url).trim() !== String(a.url).trim()) return undefined;
        return Object.entries(s.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
      };
      const candidates = [...new Set(stored.map(valueIn).filter((v) => v !== undefined && v !== '***'))];
      const kept = valueIn(stored[index]) ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (kept === undefined || kept === '***') {
        throw new BadRequestException(coded('FLOW_HEADER_VALUE_REQUIRED', `Enter the value of the ${name} header again (action ${index + 1})`, { header: name, action: index + 1 }));
      }
      headers[name] = kept;
    }
    return { ...a, headers };
  });
}

/** Strip the webhookSecret from a flow record before sending to the caller. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sanitizeFlow(flow: any) {
  if (!flow) return flow;
  const { webhookSecret: _secret, actions, ...rest } = flow;
  return {
    ...rest,
    // Expose a stable boolean so the UI knows whether a webhook secret is configured.
    webhookSecretConfigured: !!_secret,
    actions: Array.isArray(actions) ? maskFlowActions(actions as FlowAction[]) : actions,
  };
}

const seenKey = (flowId: string, signature: string) => `flow:webhook:seen:${flowId}:${signature}`;

/** Generate a cryptographically random 32-byte hex webhook secret. */
function generateWebhookSecret(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Verify an HMAC-SHA256 signature supplied in the `x-basefyio-signature` header.
 * The expected signature is `sha256=<hex>` over the raw request body.
 * Returns true when the signature matches, false otherwise.
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: Buffer,
  signature: string,
): boolean {
  if (!signature?.startsWith('sha256=')) return false;
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
  } catch {
    return false;
  }
}

// cron-parser is a CommonJS module; require() avoids esModuleInterop issues.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseExpression: cronParseExpression } = require('cron-parser') as typeof import('cron-parser');

/** Longest cron expression accepted; naming all 60 minutes one by one takes 170 characters. The parser expands every
 * list item in memory, so an unbounded list could exhaust the process. */
const MAX_CRON_LENGTH = 500;

/** Parse and validate a 5-field cron expression. Returns the interval object. */
export function parseCron(expr: string) {
  if (expr.length > MAX_CRON_LENGTH) {
    throw new BadRequestException(coded('FLOW_CRON_TOO_LONG', `A cron expression may be at most ${MAX_CRON_LENGTH} characters`, { max: MAX_CRON_LENGTH }));
  }
  try {
    return cronParseExpression(expr, { iterator: false });
  } catch {
    throw new BadRequestException(coded('FLOW_CRON_INVALID', `Invalid cron expression: "${expr}"`, { cron: expr }));
  }
}

/**
 * A sql.read action's query, checked when the flow is saved and again before it runs:
 * one read statement that the SQL editor's guard accepts (#165).
 */
export function assertReadOnlyFlowQuery(query: unknown): void {
  if (typeof query !== 'string' || !query.trim()) throw new BadRequestException(coded('FLOW_SQL_REQUIRED', 'A sql.read action needs a query'));
  if (query.length > MAX_FLOW_SQL_LENGTH) {
    throw new BadRequestException(coded('FLOW_SQL_TOO_LONG', `A sql.read query may be at most ${MAX_FLOW_SQL_LENGTH} characters`, { max: MAX_FLOW_SQL_LENGTH }));
  }
  const notRead = findNonReadStatement(query);
  if (notRead) {
    throw new BadRequestException(
      coded('FLOW_SQL_NOT_READ', `A sql.read action runs one SELECT, WITH, VALUES, TABLE or EXPLAIN statement (found ${notRead})`, { found: notRead, kind: nonReadKind(notRead) }),
    );
  }
  const forbidden = findForbiddenSqlPattern(query, 'owner');
  if (forbidden) throw new BadRequestException(coded('FLOW_SQL_FORBIDDEN', `Forbidden SQL operation: ${forbidden}`, { operation: forbidden }));
}

/**
 * Placeholders may sit in a URL's path, query or fragment, never in its scheme or host (#165): the
 * host a flow calls is fixed when it is saved.
 */
export function assertNoTemplateInOrigin(url: string): void {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url.trim());
  const origin = m ? m[0] : url.trim();
  if (origin.includes('{{')) {
    throw new BadRequestException('Template values ({{…}}) may be used in the URL path or query, not in its host');
  }
}

const TRIGGER_TYPES = ['manual', 'webhook', 'schedule'];
const ACTION_TYPES = ['log', 'http.request', 'sql.read'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Keeps only the fields each trigger and action type uses (#23): an action
 * switched from log to http.request no longer carries its old message, an
 * http.request without a method is a POST, and a schedule keeps only its cron.
 */
export function normalizeFlowDefinition(dto: FlowDefinitionInput): FlowDefinitionInput {
  const t = dto.trigger;
  const trigger =
    t.type === 'schedule'
      ? { type: t.type, cron: t.cron!.trim() }
      : { type: t.type };
  const actions = dto.actions.map((a) => {
    if (a.type === 'log') return { type: 'log', message: String(a.message).trim() };
    if (a.type === 'sql.read') {
      return { type: 'sql.read', query: String(a.query).trim(), ...(a.continueOnError ? { continueOnError: true } : {}) };
    }
    const method = typeof a.method === 'string' ? a.method.toUpperCase() : 'POST';
    return {
      type: 'http.request',
      method,
      url: String(a.url).trim(),
      ...(a.headers && typeof a.headers === 'object' ? { headers: a.headers } : {}),
      ...(a.body !== undefined ? { body: a.body } : {}),
      ...(a.timeoutMs !== undefined && a.timeoutMs !== null ? { timeoutMs: a.timeoutMs } : {}),
      ...(a.continueOnError ? { continueOnError: true } : {}),
    };
  });
  return { ...dto, name: dto.name.trim(), trigger, actions } as FlowDefinitionInput;
}

/**
 * Project automation flows: a trigger plus an ordered list of actions, executed
 * asynchronously on the BullMQ FLOW_QUEUE. Re-implemented from the askin "flows"
 * concept following our own patterns (no code copied).
 */
@Injectable()
export class FlowsService {
  private readonly logger = new Logger(FlowsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(FLOW_QUEUE) private readonly queue: Queue,
    private readonly projects: ProjectsService,
    private readonly entitlement: EntitlementService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly sql?: SqlService,
    @Optional() private readonly activity?: ProjectActivityService,
  ) {}

  private async assertProject(projectId: string, userId?: string): Promise<void> {
    // Throws if the project is missing or the user has no access.
    await this.projects.findOne(projectId, userId);
  }

  private async validate(dto: FlowDefinitionInput): Promise<void> {
    if (typeof dto?.name !== 'string' || !dto.name.trim()) throw new BadRequestException(coded('TOKEN_NAME_REQUIRED', 'name is required'));
    if (dto.enabled !== undefined && typeof dto.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    if (!dto.trigger || !TRIGGER_TYPES.includes(dto.trigger.type)) {
      throw new BadRequestException(`trigger.type must be one of ${TRIGGER_TYPES.join(', ')}`);
    }
    if (dto.trigger.type === 'schedule') {
      if (typeof dto.trigger.cron !== 'string' || !dto.trigger.cron.trim()) {
        throw new BadRequestException(coded('FLOW_CRON_REQUIRED', 'trigger.cron is required for schedule triggers'));
      }
      const cron = dto.trigger.cron.trim();
      // The parser fills missing fields in on its own: "5" would run on Fridays at midnight.
      if (!cron.startsWith('@') && cron.split(/\s+/).length < 5) {
        throw new BadRequestException(coded('FLOW_CRON_FIELDS', 'A cron expression has five fields: minute, hour, day of month, month, day of week'));
      }
      parseCron(cron); // throws BadRequestException on bad expression
    }
    if (!Array.isArray(dto.actions) || dto.actions.length === 0) {
      throw new BadRequestException(coded('FLOW_ACTION_REQUIRED', 'at least one action is required'));
    }
    if (dto.actions.length > MAX_FLOW_ACTIONS) {
      throw new BadRequestException(coded('FLOW_ACTION_LIMIT', `A flow may have at most ${MAX_FLOW_ACTIONS} actions`, { max: MAX_FLOW_ACTIONS }));
    }
    for (const a of dto.actions) {
      if (!a || !ACTION_TYPES.includes(a.type)) {
        throw new BadRequestException(`action.type must be one of ${ACTION_TYPES.join(', ')}`);
      }
      if (a.type === 'log' && !(typeof a.message === 'string' && a.message.trim())) {
        throw new BadRequestException(coded('FLOW_LOG_MESSAGE_REQUIRED', 'A log action needs a message'));
      }
      if (a.type === 'sql.read') assertReadOnlyFlowQuery(a.query);
      if (a.type === 'http.request') {
        if (!a.url) throw new BadRequestException(coded('FLOW_URL_REQUIRED', 'http.request action requires a url'));
        assertNoTemplateInOrigin(String(a.url));
        if (a.method !== undefined && !HTTP_METHODS.includes(String(a.method).toUpperCase())) {
          throw new BadRequestException(`http.request method must be one of ${HTTP_METHODS.join(', ')}`);
        }
        if (a.timeoutMs !== undefined && a.timeoutMs !== null && !isHttpTimeout(a.timeoutMs)) {
          throw new BadRequestException(
            coded('FLOW_TIMEOUT_INVALID', `http.request timeoutMs must be a whole number from ${MIN_HTTP_TIMEOUT_MS} to ${MAX_HTTP_TIMEOUT_MS}`, { min: MIN_HTTP_TIMEOUT_MS, max: MAX_HTTP_TIMEOUT_MS }),
          );
        }
        await assertSafeUrl(a.url);
      }
    }
  }

  /**
   * Compute the next fire time for a schedule flow after `after` (default: now).
   * Returns null if the trigger is not a schedule type.
   */
  computeNextRunAt(trigger: FlowDefinitionInput['trigger'], after?: Date): Date | null {
    if (trigger.type !== 'schedule' || !trigger.cron?.trim()) return null;
    const interval = parseCron(trigger.cron.trim());
    if (after) {
      // advance the cursor past `after`
      interval.reset(after);
    }
    return interval.next().toDate();
  }

  async list(projectId: string, userId?: string) {
    await this.assertProject(projectId, userId);
    const flows = await this.prisma.flow.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });
    return flows.map(sanitizeFlow);
  }

  async get(projectId: string, id: string, userId?: string) {
    await this.assertProject(projectId, userId);
    const flow = await this.prisma.flow.findFirst({ where: { id, projectId } });
    if (!flow) throw new NotFoundException(coded('FLOW_NOT_FOUND', 'Flow not found'));
    return sanitizeFlow(flow);
  }

  /** Internal get — returns the raw record including webhookSecret. Used by the webhook handler. */
  async getRaw(projectId: string, id: string) {
    const flow = await this.prisma.flow.findFirst({ where: { id, projectId } });
    if (!flow) throw new NotFoundException(coded('FLOW_NOT_FOUND', 'Flow not found'));
    return flow;
  }

  async create(projectId: string, input: FlowDefinitionInput, userId?: string) {
    await this.assertProject(projectId, userId);
    await this.entitlement.assertCan(projectId, EntitlementKey.FLOWS);
    await this.validate(input);
    const dto = normalizeFlowDefinition(input);
    const enabled = dto.enabled ?? true;
    const nextRunAt = enabled ? this.computeNextRunAt(dto.trigger) : null;
    // Auto-assign a webhook secret for webhook-triggered flows.
    const webhookSecret = dto.trigger.type === 'webhook' ? generateWebhookSecret() : null;
    const created = await this.prisma.flow.create({
      data: {
        projectId,
        name: dto.name.trim(),
        enabled,
        trigger: dto.trigger as unknown as Prisma.InputJsonValue,
        actions: dto.actions as unknown as Prisma.InputJsonValue,
        nextRunAt,
        webhookSecret,
      },
    });
    // Return the secret once at creation time so the user can record it.
    if (webhookSecret) {
      return { ...sanitizeFlow(created), webhookSecret };
    }
    return sanitizeFlow(created);
  }

  async update(projectId: string, id: string, input: FlowDefinitionInput, userId?: string) {
    // assertProject first so an unauthorized caller cannot infer whether the flow exists.
    await this.assertProject(projectId, userId);
    // getRaw so we can carry the existing secret forward when trigger type stays webhook.
    const existing = await this.getRaw(projectId, id);
    await this.validate(input);
    const normalized = normalizeFlowDefinition(input);
    const dto = {
      ...normalized,
      actions: restoreMaskedHeaders(normalized.actions, (existing.actions as unknown as FlowAction[]) ?? []),
    };
    // A change that does not mention it leaves a switched-off flow off.
    const enabled = dto.enabled ?? existing.enabled;
    const nextRunAt = enabled ? this.computeNextRunAt(dto.trigger) : null;
    // Preserve the existing webhook secret if the trigger stays webhook; generate
    // a new one if it was not webhook before but is now; clear it if no longer webhook.
    let webhookSecret: string | null = existing.webhookSecret ?? null;
    let newSecret = false;
    if (dto.trigger.type !== 'webhook') {
      webhookSecret = null;
    } else if (!webhookSecret) {
      webhookSecret = generateWebhookSecret();
      newSecret = true;
    }
    const updated = await this.prisma.flow.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        enabled,
        trigger: dto.trigger as unknown as Prisma.InputJsonValue,
        actions: dto.actions as unknown as Prisma.InputJsonValue,
        nextRunAt,
        webhookSecret,
      },
    });
    // A flow that just became a webhook flow shows its new secret once, as on create.
    return newSecret ? { ...sanitizeFlow(updated), webhookSecret } : sanitizeFlow(updated);
  }

  /** Rotate the webhook secret for a webhook-triggered flow. Returns the new secret. */
  async rotateWebhookSecret(projectId: string, id: string, userId?: string) {
    const flow = await this.getRaw(projectId, id);
    // Confirm user has access to this project
    await this.assertProject(projectId, userId);
    if ((flow.trigger as unknown as FlowDefinitionInput['trigger']).type !== 'webhook') {
      throw new BadRequestException(coded('FLOW_NOT_WEBHOOK', 'Flow is not a webhook-triggered flow'));
    }
    const webhookSecret = generateWebhookSecret();
    await this.prisma.flow.update({ where: { id }, data: { webhookSecret } });
    return { webhookSecret };
  }

  async setEnabled(projectId: string, id: string, enabled: boolean, userId?: string) {
    const flow = await this.getRaw(projectId, id);
    await this.assertProject(projectId, userId);
    const trigger = flow.trigger as unknown as FlowDefinitionInput['trigger'];
    // When re-enabling a schedule flow, set the next run time from now so it
    // doesn't immediately fire for every missed minute while it was disabled.
    const nextRunAt = enabled ? this.computeNextRunAt(trigger) : null;
    // Sanitized: the raw record carries the webhook secret, which is shown only once.
    return sanitizeFlow(await this.prisma.flow.update({ where: { id }, data: { enabled, nextRunAt } }));
  }

  async remove(projectId: string, id: string, userId?: string) {
    await this.get(projectId, id, userId);
    await this.prisma.flow.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * A page of the flow's runs, newest first. `before` is the id of the last run of the previous page;
   * it must belong to this flow.
   */
  async runs(projectId: string, id: string, userId?: string, page: { limit?: string; before?: string } = {}) {
    await this.get(projectId, id, userId);
    let take = DEFAULT_RUNS_PAGE;
    if (page.limit !== undefined && page.limit !== '') {
      take = /^\d+$/.test(page.limit) ? Number(page.limit) : 0;
      if (take < 1 || take > MAX_RUNS_PAGE) {
        throw new BadRequestException(`"limit" must be between 1 and ${MAX_RUNS_PAGE}`);
      }
    }
    const where = { flowId: id, projectId };
    if (page.before) {
      const anchor = await this.prisma.flowRun.findFirst({ where: { ...where, id: page.before }, select: { id: true } });
      if (!anchor) throw new BadRequestException('"before" is not a run of this flow');
    }
    return this.prisma.flowRun.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      ...(page.before ? { cursor: { id: page.before }, skip: 1 } : {}),
    });
  }

  async trigger(projectId: string, id: string, input: unknown, userId?: string) {
    const flow = await this.getRaw(projectId, id);
    await this.assertProject(projectId, userId);
    await this.entitlement.assertCan(projectId, EntitlementKey.FLOWS);
    if (!flow.enabled) throw new BadRequestException(coded('FLOW_DISABLED', 'Flow is disabled'));
    return this.enqueue(flow.id, projectId, input);
  }

  /**
   * Trigger a webhook-type flow from an external caller.
   * Validates the HMAC-SHA256 signature and fires the flow.
   * No user auth — authentication is the per-flow HMAC secret.
   */
  async triggerViaWebhook(
    flowId: string,
    rawBody: Buffer,
    signature: string | WebhookSignatures,
    input: unknown,
  ) {
    const sigs: WebhookSignatures = typeof signature === 'string' ? { legacy: signature } : signature;
    // Look up the flow by ID alone; we don't require a projectId in the URL so the
    // caller only needs the flow ID and the secret — not the project ID.
    const flow = await this.prisma.flow.findUnique({ where: { id: flowId } });
    if (!flow) throw new NotFoundException(coded('FLOW_NOT_FOUND', 'Flow not found'));
    if (!flow.enabled) throw new BadRequestException(coded('FLOW_DISABLED', 'Flow is disabled'));
    const trigger = flow.trigger as unknown as FlowDefinitionInput['trigger'];
    if (trigger.type !== 'webhook') {
      throw new BadRequestException(coded('FLOW_NOT_WEBHOOK', 'Flow is not a webhook-triggered flow'));
    }
    if (!flow.webhookSecret) {
      // Should never happen for webhook flows, but guard defensively.
      throw new BadRequestException('Webhook secret not configured');
    }
    let seen: string | undefined;
    if (sigs.timestamped) {
      // #316: the timestamp is signed, so a captured request expires after the tolerance window.
      const verdict = verifyTimestampedSignature(
        flow.webhookSecret,
        rawBody,
        sigs.timestamped,
        Math.floor(Date.now() / 1000),
        webhookToleranceSeconds(),
      );
      if (!verdict.ok) {
        throw new UnauthorizedException(
          verdict.reason === 'expired'
            ? `Webhook timestamp is outside the ${webhookToleranceSeconds()} s tolerance window`
            : verdict.reason === 'malformed'
              ? `Malformed ${SIGNATURE_HEADER} header; expected t=<unix seconds>,v1=<hex>`
              : 'Invalid webhook signature',
        );
      }
      // Inside the window, the same signed request is accepted once.
      if (!(await this.firstUse(flow.id, verdict.signature))) {
        throw new UnauthorizedException('Webhook request already received (replay)');
      }
      seen = verdict.signature;
    } else if (!sigs.legacy || !verifyWebhookSignature(flow.webhookSecret, rawBody, sigs.legacy)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    // Asked after the signature, so only the holder of the secret learns that the project is gone.
    if (await this.projectDeleted(flow.projectId)) throw new NotFoundException(coded('FLOW_NOT_FOUND', 'Flow not found'));
    await this.entitlement.assertCan(flow.projectId, EntitlementKey.FLOWS);
    try {
      return await this.enqueue(flow.id, flow.projectId, input);
    } catch (err) {
      // Not taken: the sender may deliver the same signed request again.
      if (seen) await this.redis?.getDurableClient().del(seenKey(flow.id, seen)).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Replay cache for timestamped webhook signatures: SET NX with the tolerance window as TTL,
   * on the shared (durable) Redis so every API replica sees it. Without Redis, or if Redis
   * fails, the request is let through: the timestamp window still bounds a replay.
   */
  private async firstUse(flowId: string, signature: string): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const ttl = webhookToleranceSeconds() * 2;
      const res = await this.redis.getDurableClient().set(seenKey(flowId, signature), '1', 'EX', ttl, 'NX');
      return res === 'OK';
    } catch (err: any) {
      this.logger?.warn?.(`Webhook replay cache unavailable: ${err?.message ?? err}`);
      return true;
    }
  }

  /** In the trash or permanently removed. A sleeping or deactivated project is not deleted. */
  private async projectDeleted(projectId: string): Promise<boolean> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { status: true } });
    return !project || project.status === 'DELETED';
  }

  /**
   * Internal trigger called by the scheduler; no user auth check, no entitlement
   * re-check (the scheduler only acts on existing enabled flows).
   * Moves nextRunAt to the next occurrence first: only the caller that still sees the old
   * slot starts the run, so two replicas never start it twice. Null when it was taken.
   */
  async triggerScheduled(flow: { id: string; projectId: string; nextRunAt: Date | null }, cron: string): Promise<string | null> {
    if (!(await this.advanceSchedule(flow, cron))) return null;
    try {
      const { runId } = await this.enqueue(flow.id, flow.projectId, null);
      return runId;
    } catch (err) {
      // Nothing was started: the slot is due again at the next tick, unless the flow was changed or switched off meanwhile.
      await this.prisma.flow.updateMany({
        where: { id: flow.id, enabled: true, nextRunAt: { gt: new Date() } },
        data: { nextRunAt: flow.nextRunAt },
      });
      throw err;
    }
  }

  /** Move a due schedule to its next slot without running it. False when another replica already did. */
  async advanceSchedule(flow: { id: string; nextRunAt: Date | null }, cron: string): Promise<boolean> {
    const nextRunAt = this.computeNextRunAt({ type: 'schedule', cron }, new Date());
    const { count } = await this.prisma.flow.updateMany({ where: { id: flow.id, nextRunAt: flow.nextRunAt }, data: { nextRunAt } });
    return count === 1;
  }

  private async enqueue(flowId: string, projectId: string, input: unknown) {
    const run = await this.prisma.flowRun.create({
      data: {
        flowId,
        projectId,
        status: 'queued',
        input: storable(input ?? null) as Prisma.InputJsonValue,
      },
    });
    const job = this.queue.add(
      'execute',
      { flowRunId: run.id },
      {
        // Allow one automatic retry on transient failures (network, DB blip).
        // The retry re-runs all actions; flows with side-effectful HTTP steps
        // should set continueOnError appropriately.
        attempts: 2,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: true,
        // The run itself keeps its error; the job is only kept for a look at the queue.
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
      },
    );
    try {
      await job;
    } catch (err) {
      // Without a job the run would say "queued" for ever; the caller is told that nothing started.
      await this.prisma.flowRun.deleteMany({ where: { id: run.id, status: 'queued' } }).catch(() => undefined);
      throw err;
    }
    return { runId: run.id, status: run.status };
  }

  /**
   * Executes a queued run's actions in order. Called by the FLOW_QUEUE worker.
   *
   * `attemptNumber` is the BullMQ 1-based attempt counter (1 = first try,
   * 2 = first retry, …). Retries re-run all actions from scratch because flows
   * are designed to be retriable: a failed HTTP call with no side-effect already
   * recorded in `result` is safe to retry. The attempt counter is stored so the
   * UI can show "attempt 2 of 2" instead of silently overwriting the first try.
   */
  async execute(flowRunId: string, attemptNumber = 1): Promise<void> {
    const run = await this.prisma.flowRun.findUnique({
      where: { id: flowRunId },
      include: { flow: true },
    });
    // Finished, but the worker stopped before the queue heard of it: its steps are not sent a second time.
    if (!run || run.status === 'success') return;

    // Queued before the project went to the trash. Not thrown: a retry would not change it.
    if (await this.projectDeleted(run.projectId)) {
      await this.prisma.flowRun.update({
        where: { id: run.id },
        data: { status: 'failed', error: 'The project was deleted.', finishedAt: new Date() },
      });
      return;
    }

    // On the first attempt set startedAt; on retries preserve the original
    // startedAt so the UI shows when the run first began.
    await this.prisma.flowRun.update({
      where: { id: run.id },
      data: {
        status: 'running',
        attempt: attemptNumber,
        ...(run.startedAt == null ? { startedAt: new Date() } : {}),
        // Clear a previous error/result so a successful retry shows clean state.
        error: null,
        result: Prisma.DbNull,
        finishedAt: null,
      },
    });

    const actions = (run.flow.actions as unknown as FlowAction[]) ?? [];
    const results: FlowStepResult[] = [];
    const ctx: FlowTemplateContext = {
      input: run.input ?? null,
      steps: results,
      run: { id: run.id },
      flow: { id: run.flow.id, name: run.flow.name },
    };
    const startedAt = Date.now();
    try {
      for (const action of actions) {
        const r = await this.runAction(action, run.projectId, ctx);
        results.push(storable(r));
        if (!r.ok && !action.continueOnError) {
          const what = `action ${results.length} (${action.type})`;
          throw new Error(storable(r.detail) || (r.status ? `${what} was answered with HTTP ${r.status}` : `${what} failed`));
        }
      }
      await this.prisma.flowRun.update({
        where: { id: run.id },
        data: {
          status: 'success',
          result: results as unknown as Prisma.InputJsonValue,
          finishedAt: new Date(),
        },
      });
      this.logRunFinished(run.projectId, run.id, run.flow.name, 'success', Date.now() - startedAt);
    } catch (e) {
      await this.prisma.flowRun.update({
        where: { id: run.id },
        data: {
          status: 'failed',
          result: results as unknown as Prisma.InputJsonValue,
          error: (e instanceof Error ? e.message : String(e)).slice(0, 500),
          finishedAt: new Date(),
        },
      });
      this.logRunFinished(
        run.projectId,
        run.id,
        run.flow.name,
        'failed',
        Date.now() - startedAt,
        (e instanceof Error ? e.message : String(e)).slice(0, 300),
      );
      throw e; // surface to BullMQ so retry policy applies
    }
  }

  /** A run whose job failed without recording an end (the process was lost, or the database did not answer). */
  async markLost(flowRunId: string, reason: string): Promise<void> {
    await this.prisma.flowRun.updateMany({
      where: { id: flowRunId, status: { in: ['queued', 'running'] } },
      data: { status: 'failed', error: storable(reason).slice(0, 500), finishedAt: new Date() },
    });
  }

  /** The end of a run in the project log (#165); the log never fails the run. */
  private logRunFinished(
    projectId: string,
    runId: string,
    flowName: string,
    status: 'success' | 'failed',
    ms: number,
    error?: string,
  ): void {
    if (!this.activity) return;
    void this.activity
      .append(projectId, {
        kind: ProjectActivityKind.FLOW_RUN_FINISHED,
        title: `Flow run ${status === 'success' ? 'succeeded' : 'failed'}: ${flowName} (${runId})`,
        detail: error ?? null,
        metadata: { runId, status, durationMs: ms },
      })
      .catch(() => undefined);
  }

  private async runAction(action: FlowAction, projectId: string, ctx?: FlowTemplateContext): Promise<FlowStepResult> {
    const started = Date.now();
    const r = await this.runActionInner(action, projectId, ctx);
    return { ...r, durationMs: Date.now() - started };
  }

  private async runActionInner(action: FlowAction, projectId: string, ctx?: FlowTemplateContext): Promise<FlowStepResult> {
    if (action.type === 'sql.read') {
      if (!this.sql) return { type: 'sql.read', ok: false, detail: 'SQL is not available on this server' };
      try {
        assertReadOnlyFlowQuery(action.query);
        // The project's own database, read only and rolled back, through the SQL editor's guard.
        const res = await this.sql.execute(projectId, String(action.query), undefined, {
          readOnly: true,
          limit: FLOW_SQL_ROW_LIMIT,
        });
        const rows = Array.isArray(res.rows) ? res.rows : [];
        const preview = JSON.stringify(rows.slice(0, 5));
        return {
          type: 'sql.read',
          ok: true,
          detail: `${rows.length} row(s)${rows.length ? `: ${preview.length > 800 ? `${preview.slice(0, 799)}…` : preview}` : ''}`,
        };
      } catch (e: any) {
        const msg = e?.response?.message ?? e?.message ?? String(e);
        return { type: 'sql.read', ok: false, detail: String(Array.isArray(msg) ? msg.join('; ') : msg).slice(0, 300) };
      }
    }
    if (action.type === 'log') {
      const message = ctx ? renderTemplate(action.message ?? '', ctx) : action.message ?? '';
      this.logger.log(`[flow] ${message}`);
      return { type: 'log', ok: true, detail: message.length > 2000 ? `${message.slice(0, 1999)}…` : message };
    }
    if (action.type === 'http.request') {
      if (!action.url) return { type: 'http.request', ok: false, detail: 'missing url' };
      // Template values are URL-encoded in the URL, so they cannot change its host or add segments.
      let url: string;
      let pinned: SafeAddress;
      try {
        url = ctx ? renderTemplate(action.url, ctx, { encode: true }) : action.url;
        pinned = await resolveSafeUrl(url);
      } catch (e: any) {
        return { type: 'http.request', ok: false, detail: String(e?.message ?? e).slice(0, 200) };
      }
      // A step's own timeout bounds the whole call; the default only bounds inactivity.
      const ownTimeout = isHttpTimeout(action.timeoutMs) ? action.timeoutMs : undefined;
      const deadline = ownTimeout ? AbortSignal.timeout(ownTimeout) : undefined;
      const headers = ctx ? renderHeaders(action.headers, ctx) : action.headers;
      const sentBody = ctx ? renderBody(action.body, ctx) : action.body;
      try {
        const res = await axios.request({
          method: action.method || 'POST',
          url,
          headers,
          data: sentBody,
          timeout: ownTimeout ?? DEFAULT_HTTP_TIMEOUT_MS,
          ...(deadline ? { signal: deadline } : {}),
          // Do NOT follow redirects: a 3xx to a private/loopback host would
          // bypass the SSRF guard that only validated the original URL.
          maxRedirects: 0,
          // Connect to the address the guard checked, not to a fresh lookup of the name, and
          // never through a proxy from the environment (the pin would then apply to the proxy).
          lookup: pinnedLookup(pinned),
          proxy: false,
          // Only the start of the body is kept; a larger answer fails the step instead of being buffered.
          maxContentLength: MAX_HTTP_RESPONSE_BYTES,
          // The body is only shown, never parsed.
          responseType: 'text',
          transformResponse: [(d: unknown) => d],
          validateStatus: () => true,
        });
        // A redirect is not followed, so the request did not reach its destination: the step fails.
        const redirected = res.status >= 300 && res.status < 400;
        const responseBody = responsePreview(res.data, headers, sentBody);
        return {
          type: 'http.request',
          ...(responseBody ? { responseBody } : {}),
          ok: res.status < 300,
          status: res.status,
          ...(redirected ? { detail: 'redirect not followed; use the final URL' } : {}),
        };
      } catch (e) {
        return {
          type: 'http.request',
          ok: false,
          detail: deadline?.aborted
            ? `timed out after ${ownTimeout} ms`
            : (e instanceof Error ? e.message : String(e)).slice(0, 200),
        };
      }
    }
    return { type: action.type, ok: false, detail: 'unknown action type' };
  }
}
