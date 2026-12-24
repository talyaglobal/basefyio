import {
  BadRequestException,
  Body,
  Logger,
  Controller,
  ConflictException,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { RealtimeDataService, RealtimeKind } from './realtime-data.service';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { QueryAccessTokenGuard } from './query-access-token.guard';
import {
  BROADCAST_CHANNEL_RE,
  BroadcastInput,
  RealtimeBroadcastService,
} from './realtime-broadcast.service';
import { RealtimePolicyService } from './realtime-policy.service';
import { RealtimePresenceService } from './realtime-presence.service';
import { RealtimeReplayService } from './realtime-replay.service';
import { DATA_API_DISABLED } from '../../common/guards/data-api.guard';
import { RealtimeTicketService } from './realtime-ticket.service';
import { parseRowFilters } from './realtime-filter';
import { WalGatesService, walSwitchOn as walSwitchOnModules } from './wal/wal-gates.service';
import { WalDecoderService } from './wal/wal-decoder.service';
import { WalPublicationService } from './wal/wal-publication.service';
import { WalSourceService } from './wal/wal-source.service';
import { WAL_LIMITS, WAL_SCHEMA_KIND } from './wal/wal.constants';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EntitlementKey } from '../entitlement/entitlement-key';
import { ConfigService } from '@nestjs/config';
import { ApiKeyCacheService } from '../../common/guards/api-key-cache.service';
import {
  CHANNEL_ACCESS_MODULE_KEY,
  ChannelAccessSettings,
  channelAccessFromStored,
  channelAccessView,
  channelActorOf,
  channelForbidden,
  firstDenied,
  parseChannelAccessInput,
} from './realtime-channel-access';
import { WouldDenyCounter, envSwitchOn } from '../../common/utils/enforce-switch';
import { coded } from '../../common/errors/coded';

const ENTITY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PRESENCE_KEY_RE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const PRESENCE_META_MAX_BYTES = 1024;
/** A ping frame keeps proxies from closing an idle stream. */
const HEARTBEAT_MS = 25_000;
/** The longest a stream waits for its binding and source lookups before it opens anyway (#452). */
export const PREFLIGHT_LOOKUP_MS = 3_000;

/** `promise`, or `fallback` once `ms` have passed or when it fails. */
export function within<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([promise.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/**
 * Splits `channels` — a comma list of `table:<name>`, `collection:<name>` or
 * `broadcast:<name>` — into the valid ones and the rest. A table named with
 * its schema (`table:public.orders`, `collection:nosql.posts`) is accepted as
 * the plain name, since that is the only schema realtime serves.
 */
export function classifyChannels(raw: string | undefined): { channels: string[]; invalid: string[] } {
  const channels: string[] = [];
  const invalid: string[] = [];
  for (const item of (raw || '').split(',').map((c) => c.trim()).filter(Boolean)) {
    const i = item.indexOf(':');
    const kind = i > 0 ? item.slice(0, i) : '';
    let entity = i > 0 ? item.slice(i + 1) : '';
    if (kind === 'table') entity = entity.replace(/^public\./, '');
    if (kind === 'collection') entity = entity.replace(/^nosql\./, '');
    const ok =
      ((kind === 'table' || kind === 'collection') && ENTITY_RE.test(entity)) ||
      (kind === 'broadcast' && BROADCAST_CHANNEL_RE.test(entity));
    if (ok) {
      const channel = `${kind}:${entity}`;
      if (!channels.includes(channel)) channels.push(channel);
    } else {
      invalid.push(item.slice(0, 140));
    }
  }
  return { channels, invalid };
}

/** The valid channels of a `channels` list (see classifyChannels). */
export function parseChannels(raw: string | undefined): string[] {
  return classifyChannels(raw).channels;
}

/**
 * The stream's `channels`, or a 400 naming what is wrong. An unknown channel
 * used to be dropped silently, and a list left empty that way meant "every
 * table" — the opposite of what the client asked for.
 */
export function requireValidChannels(raw: string | undefined): string[] {
  const { channels, invalid } = classifyChannels(raw);
  if (invalid.length > 0) {
    throw new BadRequestException(
      `Unknown channel${invalid.length > 1 ? 's' : ''} ${invalid.map((c) => `"${c}"`).join(', ')}. ` +
        'Use table:<name>, collection:<name> or broadcast:<name>; table and collection names are letters, digits and underscores.',
    );
  }
  return channels;
}

/**
 * Turning a project's Data API off closes the row-data side of realtime too
 * (#315): a `table:` or `collection:` channel, or no channels at all (= every
 * enabled entity), is a 403 with code DATA_API_DISABLED, for every key
 * including the service key, as on `rest/v1`. Broadcast-only streams carry no
 * row data and stay open. `project` is the row ApiKeyGuard left on
 * `req.apiKeyProject`; when it is missing or does not say, nothing is refused.
 */
export function assertDataApiAllowsChannels(
  project: { dataApiEnabled?: boolean | null } | undefined,
  channels: string[],
): void {
  if (project?.dataApiEnabled !== false) return;
  const carriesRows = channels.length === 0 || channels.some((c) => !c.startsWith('broadcast:'));
  if (carriesRows) {
    throw new ForbiddenException({ statusCode: 403, code: 'DATA_API_DISABLED', message: DATA_API_DISABLED });
  }
}

const LAST_EVENT_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The id of the last event a reconnecting client saw: `Last-Event-ID` header or `last_event_id` query. */
export function lastEventIdOf(req: Request): string | undefined {
  const header = req.headers?.['last-event-id'];
  const query = (req.query as Record<string, unknown> | undefined)?.last_event_id;
  const raw = (Array.isArray(header) ? header[0] : header) ?? (typeof query === 'string' ? query : undefined);
  const value = typeof raw === 'string' ? raw.trim() : '';
  return LAST_EVENT_ID_RE.test(value) ? value : undefined;
}

/**
 * Env switch (#604): `on` pins a signed-in member's presence key to its verified user id. A key that
 * is neither the user's id nor starts with `<user id>:` is stored as `<user id>:<key>`, so a signed-in
 * user can no longer join under another user's id. Off (the default) keeps the key as sent and logs
 * the keys it would have prefixed.
 */
export const PRESENCE_KEY_PIN_ENV = 'REALTIME_PRESENCE_KEY_PIN';
const presenceKeyPinWouldDeny = new WouldDenyCounter(
  new Logger('RealtimePresenceKey'),
  `${PRESENCE_KEY_PIN_ENV}=on would prefix a signed-in member's presence key with its user id`,
);

/**
 * `presence=<key>` makes the subscriber a member of each channel it subscribes
 * to; `presence=auto` uses the signed-in user's id. `presence_meta` is a small
 * JSON object shown to the other members.
 */
export function parsePresence(
  presenceRaw: string | undefined,
  metaRaw: string | undefined,
  payload: ApiKeyPayload,
  channels: string[],
  env: NodeJS.ProcessEnv = process.env,
): { key: string; meta?: Record<string, unknown> } | undefined {
  const raw = presenceRaw?.trim();
  if (!raw) return undefined;

  let key = raw;
  if (raw === 'auto') {
    const sub = payload.jwtClaims?.sub;
    if (typeof sub !== 'string' || !sub) {
      throw new BadRequestException('presence=auto requires a signed-in user (send the access token)');
    }
    key = sub;
  }
  if (!PRESENCE_KEY_RE.test(key)) {
    throw new BadRequestException('presence key must match ^[A-Za-z0-9_.:@-]{1,128}$');
  }
  if (channels.length === 0) {
    throw new BadRequestException('presence requires explicit channels');
  }
  // #604: a signed-in user's free key is not theirs to choose when it could pass for someone else's.
  const userId = payload.jwtClaims?.sub;
  if (
    payload.role !== 'service' &&
    payload.dbRole === 'authenticated' &&
    typeof userId === 'string' &&
    userId &&
    key !== userId &&
    !key.startsWith(`${userId}:`)
  ) {
    if (envSwitchOn(env[PRESENCE_KEY_PIN_ENV])) key = `${userId}:${key}`;
    else presenceKeyPinWouldDeny.hit(`project ${payload.projectId}`);
  }

  let meta: Record<string, unknown> | undefined;
  if (metaRaw !== undefined && metaRaw !== '') {
    if (Buffer.byteLength(metaRaw, 'utf8') > PRESENCE_META_MAX_BYTES) {
      throw new BadRequestException(`presence_meta must be at most ${PRESENCE_META_MAX_BYTES} bytes`);
    }
    try {
      const parsed = JSON.parse(metaRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      meta = parsed as Record<string, unknown>;
    } catch {
      throw new BadRequestException('presence_meta must be a JSON object');
    }
  }
  // A presence key is whatever the client chose, so it proves nothing: anyone
  // with the anon key can join under a real user's id (#437). The server adds
  // the id it verified from the access token as `verified_user_id`, and removes
  // one a client sent itself; members are identified by that field, not by key.
  const sub = payload.jwtClaims?.sub;
  if (meta && VERIFIED_USER_FIELD in meta) {
    const { [VERIFIED_USER_FIELD]: _forged, ...rest } = meta;
    meta = rest;
  }
  if (typeof sub === 'string' && sub) {
    meta = { ...(meta ?? {}), [VERIFIED_USER_FIELD]: sub };
  }
  return { key, meta };
}

/** Presence meta field the server fills with the signed-in member's user id (#437). */
export const VERIFIED_USER_FIELD = 'verified_user_id';

/**
 * When a signed-in subscriber's stream must end: its access token's `exp`
 * (#436). Undefined for the anon and service keys, for a token without `exp`,
 * and when REALTIME_TOKEN_EXPIRY_CLOSE=off (the former behaviour, an escape
 * hatch for the deployment).
 */
export function tokenExpiryOf(payload: ApiKeyPayload, env: NodeJS.ProcessEnv = process.env): number | undefined {
  if ((env.REALTIME_TOKEN_EXPIRY_CLOSE ?? '').toLowerCase() === 'off') return undefined;
  if (payload.dbRole !== 'authenticated') return undefined;
  const exp = Number(payload.jwtClaims?.exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : undefined;
}

/**
 * The project's channel access rules (#437) as ApiKeyGuard read them off the key's project row
 * (`req.apiKeyProject.realtimeChannelAccess`); null = switch off, today's behaviour.
 */
export function channelAccessOf(req: Request): ChannelAccessSettings | null {
  return ((req as any).apiKeyProject?.realtimeChannelAccess as ChannelAccessSettings | null | undefined) ?? null;
}

/**
 * Refuses (403 CHANNEL_FORBIDDEN) a stream that may not listen to one of its broadcast channels, or
 * whose presence key may not be a member of one of its channels. Nothing is refused with the switch off.
 */
export function assertChannelAccess(
  settings: ChannelAccessSettings | null,
  payload: ApiKeyPayload,
  channels: string[],
  presence: boolean,
): void {
  if (!settings?.enabled) return;
  const actor = channelActorOf(payload);
  const join = firstDenied(settings, actor, 'join', channels);
  if (join) throw channelForbidden(actor, 'join', join);
  if (presence) {
    const track = firstDenied(settings, actor, 'presence', channels);
    if (track) throw channelForbidden(actor, 'presence', track);
  }
}

// Express's answer behind the trusted proxies (`trust proxy` in main.ts); the
// left-most X-Forwarded-For hop is whatever the client chose to send.
function clientIpOf(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/** Public app-facing realtime stream: data changes, presence and broadcasts. */
@Controller('realtime/v1')
export class RealtimeDataStreamController {
  constructor(
    private readonly realtime: RealtimeDataService,
    private readonly broadcastService: RealtimeBroadcastService,
    @Optional() private readonly tickets?: RealtimeTicketService,
  ) {}

  /**
   * A single-use stream ticket for a signed-in user (#433): post the access
   * token in the Authorization header (with the anon key), then open the
   * stream with `?ticket=` instead of putting the token in its URL.
   */
  @Post('ticket')
  @HttpCode(201)
  @UseGuards(ApiKeyGuard)
  async ticket(@Req() req: Request) {
    const payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new UnauthorizedException(coded('API_KEY_INVALID', 'Invalid API key'));
    if (!this.tickets) throw new BadRequestException('Stream tickets are not available');
    return this.tickets.issue(payload);
  }

  /**
   * SSE stream for one project.
   *
   * The route sits behind ApiKeyGuard, the same guard as `rest/v1`. It accepts
   * the anon key from the `apikey` header or, because EventSource cannot set
   * headers, from `?apikey=`. A URL ends up in access logs, browser history and
   * Referer headers, so the secret service key is refused from the query string
   * (the guard's rule) — a server may still subscribe with it in the header.
   *
   * A signed-in user's access token may come as `Authorization: Bearer` or, for
   * EventSource, as `?access_token=` (QueryAccessTokenGuard copies it into the
   * header before ApiKeyGuard verifies it). The role and claims the guard
   * resolves are recorded on the subscriber: on a table with row-level
   * security, each subscriber receives only the rows its role may select; a
   * table without RLS is delivered to everyone, as before.
   *
   * channels: comma list of `table:<name>` / `collection:<name>` /
   * `broadcast:<name>`, or omit for every enabled entity. Anything else is a
   * 400. A table or collection whose realtime is not enabled is accepted (it
   * starts delivering once enabled) and named in the `ready` frame and in a
   * `warning` frame; with `strict=true` it is a 404 instead.
   * presence: a member key (or `auto` for the user's id) to join each channel.
   * Last-Event-ID (header) or `last_event_id`: replay what came after it.
   * A project whose Data API is off answers 403 DATA_API_DISABLED unless every
   * channel is a broadcast channel (assertDataApiAllowsChannels).
   */
  @Get('stream')
  @UseGuards(QueryAccessTokenGuard, ApiKeyGuard)
  async stream(
    @Query('channels') channelsRaw: string | undefined,
    @Query('presence') presenceRaw: string | undefined,
    @Query('presence_meta') presenceMetaRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    let payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new UnauthorizedException(coded('API_KEY_INVALID', 'Invalid API key'));

    const query = (req.query ?? {}) as Record<string, unknown>;
    if (query.ticket !== undefined) {
      if (typeof query.ticket !== 'string' || !this.tickets) throw new UnauthorizedException('Invalid or expired stream ticket');
      if (payload.role === 'service' || payload.dbRole !== 'anon') {
        throw new BadRequestException('Send either a stream ticket or an access token, with the anon key');
      }
      const t = await this.tickets.redeem(query.ticket, payload.projectId);
      payload = { ...payload, dbRole: t.dbRole, jwtClaims: t.jwtClaims };
    }

    const channels = requireValidChannels(channelsRaw);
    assertDataApiAllowsChannels((req as any).apiKeyProject, channels);
    const filters = parseRowFilters(query.filter);
    const presence = parsePresence(presenceRaw, presenceMetaRaw, payload, channels);
    // Checked on the role in force after a ticket was redeemed; open streams are checked again by the sweep.
    assertChannelAccess(channelAccessOf(req), payload, channels, !!presence);
    // Under load these lookups queue for the platform database and Redis; a stream must not wait on them
    // in silence (#452). Past the bound the stream opens without the information: an unknown binding is
    // not reported as inactive (as on a failed lookup), an unknown source is left out of `ready`.
    const [inactive, source] = await Promise.all([
      within(this.inactiveChannels(payload.projectId, channels), PREFLIGHT_LOOKUP_MS, [] as string[]),
      within(this.realtime.currentSource(payload.projectId), PREFLIGHT_LOOKUP_MS, undefined),
    ]);
    const strict = (req.query as Record<string, unknown> | undefined)?.strict;
    if (inactive.length > 0 && (strict === 'true' || strict === '1')) {
      throw new NotFoundException(
        `Realtime is not enabled for ${inactive.join(', ')} (or it does not exist). Enable it on the Realtime page of the dashboard or with PUT /api/rest/v1/realtime/bindings.`,
      );
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const lastEventId = lastEventIdOf(req);
    const expiresAt = tokenExpiryOf(payload);
    const clientId = this.realtime.subscribe(payload.projectId, channels, res, {
      role: payload.dbRole,
      jwtClaims: payload.jwtClaims,
      presenceKey: presence?.key,
      presenceMeta: presence?.meta,
      ...(inactive.length ? { inactive } : {}),
      ...(lastEventId ? { lastEventId } : {}),
      ...(filters.length ? { filters } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(source ? { source } : {}),
      channelAccess: true,
      channelAccessSettings: channelAccessOf(req),
    });
    const ping = setInterval(() => this.realtime.heartbeat(clientId), HEARTBEAT_MS);

    req.on('close', () => {
      clearInterval(ping);
      this.realtime.unsubscribe(clientId);
      res.end();
    });
  }

  /** The requested table/collection channels whose realtime is not enabled. */
  private async inactiveChannels(projectId: string, channels: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const c of channels) {
      const i = c.indexOf(':');
      const kind = c.slice(0, i);
      if (kind !== 'table' && kind !== 'collection') continue;
      try {
        if (!(await this.realtime.isEnabled(projectId, kind, c.slice(i + 1)))) out.push(c);
      } catch {
        // Unknown is not "disabled": never refuse a stream for a failed lookup.
      }
    }
    return out;
  }

  /**
   * Send a message to every subscriber of `broadcast:<channel>` without
   * touching the project database. Anon key (optionally with a signed-in
   * user's token) or service key; rate-limited and size-capped.
   */
  @Post('broadcast')
  @HttpCode(202)
  @UseGuards(ApiKeyGuard)
  async broadcast(@Body() body: BroadcastInput, @Req() req: Request) {
    const payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new UnauthorizedException(coded('API_KEY_INVALID', 'Invalid API key'));
    return this.broadcastService.broadcastFromClient(payload, body ?? {}, clientIpOf(req), channelAccessOf(req));
  }
}

function validateBindingInput(kind: unknown, entity: unknown): { kind: RealtimeKind; entity: string } {
  if (kind !== 'table' && kind !== 'collection') {
    throw new BadRequestException('kind must be "table" or "collection"');
  }
  if (typeof entity !== 'string' || !ENTITY_RE.test(entity)) {
    throw new BadRequestException('Invalid entity name');
  }
  return { kind, entity };
}

/** Dashboard-facing binding management (which entities broadcast), status and the live inspector. */
@Controller('projects/:projectId/realtime-bindings')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class RealtimeBindingsController {
  constructor(
    private readonly realtime: RealtimeDataService,
    private readonly prisma: PrismaService,
    @Optional() private readonly policy?: RealtimePolicyService,
    @Optional() private readonly broadcastService?: RealtimeBroadcastService,
    @Optional() private readonly presence?: RealtimePresenceService,
    @Optional() private readonly replay?: RealtimeReplayService,
    @Optional() private readonly walGates?: WalGatesService,
    @Optional() private readonly walDecoder?: WalDecoderService,
    @Optional() private readonly walPublications?: WalPublicationService,
    @Optional() private readonly walSource?: WalSourceService,
    @Optional() private readonly entitlement?: EntitlementService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly keyCache?: ApiKeyCacheService,
  ) {}

  private async assertMember(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true },
    });
    if (!project) throw new ForbiddenException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
  }

  @Get()
  @Scopes('realtime:read')
  async list(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    await this.assertMember(projectId, user.sub);
    return this.realtime.listBindings(projectId);
  }

  @Put()
  @Scopes('realtime:write')
  async set(
    @Param('projectId') projectId: string,
    @Body() body: { kind: RealtimeKind; entity: string; enabled: boolean },
    @CurrentUser() user: JwtPayload,
  ) {
    await this.assertMember(projectId, user.sub);
    const { kind, entity } = validateBindingInput(body?.kind, body?.entity);
    return this.realtime.setBinding(projectId, kind, entity, body.enabled === true);
  }

  /**
   * One entity on or off — the same as PUT, addressed by path. Every change
   * touches one row, so two people editing different entities never undo each
   * other.
   */
  @Patch(':kind/:entity')
  @Scopes('realtime:write')
  async patchOne(
    @Param('projectId') projectId: string,
    @Param('kind') kind: string,
    @Param('entity') entity: string,
    @Body() body: { enabled: boolean },
    @CurrentUser() user: JwtPayload,
  ) {
    await this.assertMember(projectId, user.sub);
    const valid = validateBindingInput(kind, entity);
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    return this.realtime.setBinding(projectId, valid.kind, valid.entity, body.enabled);
  }

  /**
   * Several entities at once (the dashboard's "Enable all" / "Disable all").
   * Only the entities named change; the answer is the full list afterwards, so
   * the page shows what is really stored, other people's changes included.
   */
  @Post('bulk')
  @HttpCode(200)
  @Scopes('realtime:write')
  async bulk(
    @Param('projectId') projectId: string,
    @Body() body: { enabled: boolean; entities: Array<{ kind: RealtimeKind; entity: string }> },
    @CurrentUser() user: JwtPayload,
  ) {
    await this.assertMember(projectId, user.sub);
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    if (!Array.isArray(body?.entities) || body.entities.length === 0 || body.entities.length > 500) {
      throw new BadRequestException('entities must be a non-empty array of at most 500 { kind, entity }');
    }
    const items = body.entities.map((e) => validateBindingInput(e?.kind, e?.entity));
    for (const { kind, entity } of items) {
      await this.realtime.setBinding(projectId, kind, entity, body.enabled);
    }
    return this.realtime.listBindings(projectId);
  }

  /** What limits apply to this project's realtime, and how filtering is configured. */
  @Get('status')
  @Scopes('realtime:read')
  async status(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    await this.assertMember(projectId, user.sub);
    const database = await this.walStatus(projectId);
    return {
      database,
      connectionsOnThisServer: this.realtime.localSubscriberCount(projectId),
      rlsFilter: this.policy?.getMode() ?? 'all',
      // `policy`: a DELETE on an RLS table reaches only who could read the row, with the whole row.
      rlsDelete: this.policy?.getDeleteMode?.() ?? 'policy',
      heartbeatSeconds: HEARTBEAT_MS / 1000,
      replay: {
        windowSeconds: Math.floor((this.replay?.windowMs ?? 0) / 1000),
        maxEvents: this.replay?.maxEvents ?? 0,
      },
      presence: {
        ttlSeconds: this.presence?.ttlSeconds ?? 90,
        keyMaxLength: 128,
        metaMaxBytes: PRESENCE_META_MAX_BYTES,
      },
      broadcast: this.broadcastService?.limits() ?? null,
      // Writes that produce events, and the ones that do not.
      sources: {
        events: ['REST API', 'SDK from()/insert/update/delete/upsert', 'dashboard table editor', 'collections'],
        silent: ['SQL editor', 'raw SQL from outside the platform', 'database triggers and functions'],
      },
    };
  }

  /**
   * Where this project's change events come from: `api` (the platform publishes after its own writes) or
   * `database_log` (the database's change log, so SQL from outside the platform is seen too). The
   * capability stays hidden (`available: false`) unless every gate is open for the project.
   */
  private async walStatus(projectId: string) {
    if (!this.walGates) return { available: false, blockedBy: 'server', source: 'api', stream: null, lastGap: null, limits: null };
    const cap = await this.walGates.evaluate(projectId).catch(() => ({ available: false, blockedBy: 'server' as const }));
    const requested = await this.walGates.projectSwitchOn(projectId).catch(() => false);
    const local = this.walDecoder?.status().find((s) => s.projectId === projectId) ?? null;
    const live = (await this.walSource?.apiShouldPublish(projectId).catch(() => true)) === false;
    const active = cap.available && requested && (live || local?.state === 'live');
    return {
      available: cap.available,
      blockedBy: cap.blockedBy,
      // The source in effect: `database_log` only while a stream is really live; otherwise the API path publishes.
      source: active ? 'database_log' : 'api',
      requested: requested ? 'database_log' : 'api',
      stream: requested ? { state: local?.state ?? (live ? 'live' : 'starting'), live, startedAt: local?.startedAt ?? null } : null,
      lastGap: local?.lastGap ?? null,
      limits: {
        eventsPerSecond: WAL_LIMITS.eventsPerSecond,
        burst: WAL_LIMITS.burst,
        changesPerTransactionPerTable: WAL_LIMITS.changesPerTxPerEntity,
        maxEventBytes: WAL_LIMITS.maxEventBytes,
        maxStreams: this.walDecoder?.maxStreams() ?? null,
      },
      delivery: 'best_effort_with_announced_gaps',
    };
  }

  /**
   * Channel access rules for broadcast and presence (#437): who may listen to a broadcast channel,
   * send on it, and be a presence member, by channel name pattern. `enabled: false` (the default for
   * existing projects) keeps realtime exactly as before.
   */
  @Get('channel-access')
  @Scopes('realtime:read')
  async channelAccess(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    await this.assertMember(projectId, user.sub);
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { modules: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const stored = (project.modules as Record<string, unknown> | null)?.[CHANNEL_ACCESS_MODULE_KEY];
    return channelAccessView(channelAccessFromStored(stored));
  }

  /**
   * Replace the channel access rules. Validated whole (400 on any unknown role, field or pattern);
   * patterns are prefix/wildcard strings, never regular expressions. Only the `realtime_channel_access`
   * key of `Project.modules` is written (jsonb_set), so a concurrent change to another switch is never
   * undone. The API-key cache drops the project (on every replica), so new joins and sends use the rules
   * at once; open streams are checked again within HELD_SWEEP_MS.
   */
  @Put('channel-access')
  @Scopes('realtime:write')
  async setChannelAccess(@Param('projectId') projectId: string, @Body() body: unknown, @CurrentUser() user: JwtPayload) {
    await this.assertMember(projectId, user.sub);
    const settings = parseChannelAccessInput(body);
    const stored = {
      enabled: settings.enabled,
      ...(settings.default ? { default: settings.default } : {}),
      rules: settings.rules,
    };
    const n = await this.prisma.$executeRawUnsafe(
      `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], $2::jsonb, true) WHERE "id" = $3 AND "status" <> 'DELETED'`,
      CHANNEL_ACCESS_MODULE_KEY,
      JSON.stringify(stored),
      projectId,
    );
    if (n !== 1) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    // A raw write passes the cache's Prisma hook by: drop the project's keys here.
    this.keyCache?.invalidateProject(projectId);
    return channelAccessView(settings);
  }

  /** Switch the source of this project's change events. 403: gates or plan closed. 409: stream capacity reached. */
  @Put('source')
  @Scopes('realtime:write')
  async setSource(
    @Param('projectId') projectId: string,
    @Body() body: { source: string },
    @CurrentUser() user: JwtPayload,
  ) {
    await this.assertMember(projectId, user.sub);
    if (body?.source !== 'api' && body?.source !== 'database_log') {
      throw new BadRequestException('source must be "api" or "database_log"');
    }
    if (!this.walGates || !this.entitlement) throw new ForbiddenException(coded('REALTIME_LOG_NOT_AVAILABLE', 'Realtime from the database log is not available'));
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { id: true, modules: true, dbHost: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const want = body.source === 'database_log';
    const have = walSwitchOnModules(project.modules);
    if (want && !have) {
      const blocked = await this.walGates.platformBlockedBy();
      if (blocked) throw new ForbiddenException(coded('REALTIME_LOG_NOT_ON_SERVER', 'Realtime from the database log is not available on this server'));
      if (!(await this.entitlement.can(projectId, EntitlementKey.REALTIME_WAL))) {
        throw new ForbiddenException(coded('REALTIME_LOG_PLAN_REQUIRED', 'Realtime from the database log is not included in this plan'));
      }
      const max = this.walDecoder?.maxStreams() ?? Number(this.config?.get<number>('realtimeWal.maxStreams') ?? 4);
      const taken = await this.prisma.project.count({
        where: { status: 'ACTIVE', dbHost: project.dbHost, id: { not: projectId }, modules: { path: ['realtime_wal'], equals: true } },
      });
      if (taken >= max) throw new ConflictException(coded('REALTIME_LOG_STREAMS_FULL', 'All database-log streams are in use; try again later or stay on the API source'));
    }
    if (want !== have) {
      const modules = { ...((project.modules as Record<string, unknown> | null) ?? {}) };
      if (want) modules.realtime_wal = true;
      else delete modules.realtime_wal;
      await this.prisma.project.update({ where: { id: projectId }, data: { modules: modules as any } });
      if (want) this.walPublications?.requestReconcile(projectId);
    }
    return this.walStatus(projectId);
  }

  /**
   * "Previous values": tables whose UPDATE and DELETE events carry the whole old row. Needs
   * REPLICA IDENTITY FULL on the table, which makes Postgres write the full old row into its log for
   * every update and delete on that table (more log volume, so more disk and I/O). Opt-in per table.
   * A DELETE on a table with row level security still reaches only subscribers who could read the row.
   */
  @Get('previous-values')
  @Scopes('realtime:read')
  async previousValues(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    await this.assertMember(projectId, user.sub);
    const dbName = await this.walDatabase(projectId);
    return { tables: await this.walPublications!.previousValuesTables(dbName) };
  }

  @Put('previous-values')
  @Scopes('realtime:write')
  async setPreviousValues(
    @Param('projectId') projectId: string,
    @Body() body: { entity: string; kind?: RealtimeKind; enabled: boolean },
    @CurrentUser() user: JwtPayload,
  ) {
    await this.assertMember(projectId, user.sub);
    const { kind, entity } = validateBindingInput(body?.kind ?? 'table', body?.entity);
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    const dbName = await this.walDatabase(projectId);
    const schema = kind === 'collection' ? 'nosql' : 'public';
    if (!Object.prototype.hasOwnProperty.call(WAL_SCHEMA_KIND, schema)) throw new BadRequestException('Unsupported entity');
    try {
      await this.walPublications!.setPreviousValues(dbName, schema, entity, body.enabled);
    } catch (err: any) {
      throw new ConflictException(coded('REALTIME_PREVIOUS_VALUES_FAILED', `Could not change previous values on ${entity}: ${err?.message ?? err}`, { entity, reason: String(err?.message ?? err) }));
    }
    return { entity, kind, enabled: body.enabled };
  }

  private async walDatabase(projectId: string): Promise<string> {
    if (!this.walGates || !this.walPublications) throw new ForbiddenException(coded('REALTIME_LOG_NOT_AVAILABLE', 'Realtime from the database log is not available'));
    const cap = await this.walGates.evaluate(projectId);
    if (!cap.available) throw new ForbiddenException(coded('REALTIME_LOG_NOT_FOR_PROJECT', 'Realtime from the database log is not available for this project'));
    const p = await this.prisma.project.findFirst({ where: { id: projectId, status: 'ACTIVE' }, select: { dbName: true } });
    if (!p) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    return p.dbName;
  }

  /**
   * The dashboard's live inspector: the project's change events, broadcasts
   * and presence as they happen, read as the service role (a team member sees
   * every row, as in the table editor). `channels` as for the public stream;
   * omitted = every enabled table and collection. Because it streams row
   * data, a platform token needs data:read as well as realtime:read.
   */
  @Get('inspect')
  @Scopes('realtime:read', 'data:read')
  async inspect(
    @Param('projectId') projectId: string,
    @Query('channels') channelsRaw: string | undefined,
    @CurrentUser() user: JwtPayload,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.assertMember(projectId, user.sub);
    const channels = requireValidChannels(channelsRaw);
    const source = await this.realtime.currentSource(projectId);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const clientId = this.realtime.subscribe(projectId, channels, res, { role: 'service_role', ...(source ? { source } : {}) });
    const ping = setInterval(() => this.realtime.heartbeat(clientId), HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(ping);
      this.realtime.unsubscribe(clientId);
      res.end();
    });
  }
}

/**
 * Programmatic realtime binding management for SDK clients and agents that only
 * hold a project API key (not a dashboard login). Reading is allowed with any
 * key; changing bindings requires the **service_role** key. The API key (sent as
 * the `apikey` header) identifies the project, so no project id is in the path.
 */
@Controller('rest/v1/realtime/bindings')
@UseGuards(ApiKeyGuard)
export class RealtimeApiController {
  constructor(private readonly realtime: RealtimeDataService) {}

  private payload(req: Request): ApiKeyPayload {
    const p = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!p) throw new UnauthorizedException(coded('API_KEY_INVALID', 'Invalid API key'));
    return p;
  }

  @Get()
  async list(@Req() req: Request) {
    return this.realtime.listBindings(this.payload(req).projectId);
  }

  @Put()
  async set(
    @Body() body: { kind: RealtimeKind; entity: string; enabled: boolean },
    @Req() req: Request,
  ) {
    const p = this.payload(req);
    if (p.role !== 'service') {
      throw new ForbiddenException('A service_role API key is required to change realtime bindings');
    }
    const { kind, entity } = validateBindingInput(body?.kind, body?.entity);
    return this.realtime.setBinding(p.projectId, kind, entity, body.enabled === true);
  }
}
