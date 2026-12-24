import { ProjectDeactivatedException, isProjectHeld } from '../project-hold';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  BadRequestException,
  Logger,
  UnauthorizedException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { JwksClient } from 'jwks-rsa';
import { PgBouncerService } from '../../modules/pgbouncer/pgbouncer.service';
import { KeycloakAdminService } from '../../modules/auth/keycloak-admin.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  API_KEY_SCOPE_KEY,
  ApiKeyScope,
} from '../decorators/api-key-scope.decorator';
import { COMPAT_QUERY_PARAM, DIALECT_HEADER, explicitDialect, isSupabaseCompat } from '../../modules/projects/postgrest/compat';
import { hashSecretKey, isSecretKey } from '../utils/secret-keys';
import { MauTracker } from '../../modules/billing/mau-tracker.service';
import { CustomDomainsService } from '../../modules/custom-domains/custom-domains.service';
import { ApiKeyCacheService, KeyLookup } from './api-key-cache.service';
import { RedisService } from '../../modules/redis/redis.service';
import { isRevoked } from '../auth/session-revocation';
import { csvFormulaGuardEnabled } from '../csv/formula-guard';
import { postgrestTypesEnabled } from '../../modules/projects/postgrest/value-format';
import { channelAccessFromModules } from '../../modules/realtime-data/realtime-channel-access';
import { keycloakJwksFetcher, rememberKeyFetchFailure } from '../auth/keycloak-resilience';
import {
  EMAIL_VERIFIED_TOKEN_CHECK_ENV,
  claimsCarryUnverifiedEmail,
  emailVerifiedTokenCheckMode,
  isOwnAccountAuthRoute,
  requireEmailVerifyMemo,
} from '../auth/unverified-email-token';
import {
  AAL2_CLIENT_HARDENING_ENV,
  PROJECT_TOKEN_AZP_CHECK_ENV,
  aal2HardeningMode,
  azpCheckMode,
  screenProjectToken,
} from '../auth/project-token-client';
import { coded } from '../errors/coded';

/** The project columns the guard decides on (and the Data API guard reads after it). */
const KEY_PROJECT_SELECT = {
  id: true,
  anonKey: true,
  serviceKey: true,
  serviceKeyLastUsedAt: true,
  keycloakRealm: true,
  status: true,
  deactivatedAt: true,
  dataApiEnabled: true,
  restExposedSchemas: true,
  // Per-project switches; the REST API reads `restPostgrestTypes` (#442) and
  // `restCsvFormulaGuard` (#622) from it.
  modules: true,
} as const;

/** How stale a key's "last used" may get before a request refreshes it. */
const KEY_USE_RESOLUTION_MS = 5 * 60_000;

export type PgRequestRole = 'anon' | 'authenticated' | 'service_role';

export interface ApiKeyPayload {
  projectId: string;
  /** Legacy role used by controllers for the "service-key-only" permission check. */
  role: 'anon' | 'service';
  /** PostgreSQL role to SET LOCAL before running a query (RLS). */
  dbRole: PgRequestRole;
  /** Verified JWT claims when the caller sent an Authorization: Bearer <jwt> alongside the anon key. */
  jwtClaims?: Record<string, unknown>;
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);
  private readonly jwksByRealm = new Map<string, JwksClient>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
    // Optional so the guard can still be built by hand in a test that has no
    // interest in the pooler or the realm.
    @Optional() private readonly pgbouncer?: PgBouncerService,
    @Optional() private readonly keycloak?: KeycloakAdminService,
    // Monthly active users: a verified user token is an active user (fire-and-forget).
    @Optional() private readonly mau?: MauTracker,
    // Custom domains (feedback #1): a request on a project's own hostname may only use that project's keys.
    @Optional() private readonly customDomains?: CustomDomainsService,
    // Per-replica key cache (API_KEY_CACHE); without it every request reads the database.
    @Optional() private readonly keyCache?: ApiKeyCacheService,
    // Sessions ended by sign-out (#445); without Redis a token stays valid until it expires.
    @Optional() private readonly redis?: RedisService,
  ) {}

  /** A token of a signed-out session. A Redis failure admits it, as before revocation existed. */
  private async tokenRevoked(realm: string, claims: Record<string, unknown>): Promise<boolean> {
    if (!this.redis) return false;
    try {
      return await isRevoked(this.redis.durable(), realm, claims);
    } catch (err: any) {
      this.logger.warn(`Session revocation check skipped: ${err?.message ?? err}`);
      return false;
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    // Null unless CUSTOM_DOMAINS_ENABLED and the Host is an active custom domain; checked in admit().
    request.customDomainProjectId = this.customDomains
      ? await this.customDomains.projectForHost(String(request.headers?.host ?? '')).catch(() => null)
      : null;
    const headerKey = request.headers['apikey'];
    // A browser following a link — an email verification button, an EventSource
    // subscription — cannot set headers, so the key may arrive in the query
    // string instead. Only the anon key is honoured there (checked below), since
    // URLs end up in logs, history and referrers.
    const queryKey =
      typeof request.query?.apikey === 'string' ? request.query.apikey : undefined;
    const apiKey = headerKey || queryKey;

    if (!apiKey) {
      throw new UnauthorizedException('Missing apikey');
    }

    // Status is read rather than filtered on, so a deactivated project can be
    // activated instead of refused. Anything else — deleted, or a legacy
    // frozen row — is still "invalid key", which is all a caller needs to know.
    // The Data API switch and the exposed schemas come with the same row, so the
    // Data API guard after this one needs no second query (it reads
    // `request.apiKeyProject`).
    //
    // The answer may come from the per-replica key cache (API_KEY_CACHE, at most
    // 5 s old, dropped on any write to the project or its keys); the decisions
    // below are made on it exactly as on a fresh row.
    const { project, secretKey } = await (this.keyCache
      ? this.keyCache.lookup(apiKey, () => this.loadKey(apiKey))
      : this.loadKey(apiKey));

    if (!project || (project.status !== 'ACTIVE' && project.status !== 'PAUSED')) {
      throw new UnauthorizedException(coded('API_KEY_INVALID', 'Invalid API key'));
    }

    // A project a team member deactivated stays closed until someone activates it (#314);
    // only the idle sweep's sleep is woken by a request.
    if (isProjectHeld(project)) {
      throw new ProjectDeactivatedException();
    }

    if (project.status === 'PAUSED') {
      await this.wake(project.id, project.keycloakRealm);
    }

    const isService = !!secretKey || project.serviceKey === apiKey;
    if (isService) this.noteKeyUse(apiKey, project.id, secretKey, project.serviceKeyLastUsedAt);

    request.apiKeyProject = {
      id: project.id,
      dataApiEnabled: project.dataApiEnabled,
      restExposedSchemas: project.restExposedSchemas,
      restPostgrestTypes: postgrestTypesEnabled(project.modules),
      restCsvFormulaGuard: csvFormulaGuardEnabled(project.modules),
      // Realtime channel access rules (#437), read off the same row: null = switch off.
      realtimeChannelAccess: channelAccessFromModules(project.modules),
    };

    // The service key bypasses RLS, so it must never be accepted from a URL.
    if (!headerKey && isService) {
      throw new UnauthorizedException(
        'The service key must be sent in the apikey header, not the query string',
      );
    }

    this.assertProjectHeaderMatchesKey(request, project.id);
    this.assertKeyMatchesTargetProject(request, project.id, isService);
    let dbRole: PgRequestRole = isService ? 'service_role' : 'anon';
    let jwtClaims: Record<string, unknown> | undefined;

    // Anon apikey + Bearer JWT = authenticated user context.
    // Service-role apikey always stays service_role (bypasses RLS) — we
    // ignore any Bearer header in that case to keep semantics obvious.
    if (!isService) {
      const authHeader = (request.headers['authorization'] || request.headers['Authorization']) as
        | string
        | undefined;
      if (authHeader && /^bearer /i.test(authHeader)) {
        const token = authHeader.replace(/^bearer /i, '').trim();
        // Many SDKs mirror the apikey into the Authorization header by default.
        // When the Bearer token is just the project key (not a user JWT), treat
        // the caller as anon instead of rejecting it as an invalid access token.
        if (token === apiKey || token === project.anonKey || token === project.serviceKey) {
          return this.admit(context, request, {
            projectId: project.id,
            role: isService ? 'service' : 'anon',
            dbRole,
            jwtClaims: undefined,
          });
        }
        const verified = await this.verifyProjectJwt(token, project.keycloakRealm);
        // A token of a session the user signed out of is refused like an expired one (#445).
        const claims = verified && !(await this.tokenRevoked(project.keycloakRealm, verified)) ? verified : null;
        if (claims && (await this.unconfirmedAddressCountsAsAnon(request, project.id, claims))) {
          // SEC-1218-7: an address its holder never confirmed is no identity on a project that
          // requires confirmation. The request goes on as the anon key alone, which anyone
          // holding that public key already is.
          return this.admit(context, request, { projectId: project.id, role: 'anon', dbRole, jwtClaims: undefined });
        }
        if (claims) {
          // Keycloak tokens carry no `role` claim (an anonymous session's
          // neither), so auth.jwt() ->> 'role' read NULL where policies
          // written for GoTrue tokens expect 'authenticated'. A verified user
          // token is exactly that role; a claim the realm did set is kept.
          jwtClaims = claims.role === undefined ? { ...claims, role: 'authenticated' } : claims;
          dbRole = 'authenticated';
          this.mau?.record(project.keycloakRealm, typeof claims.sub === 'string' ? claims.sub : null);
        } else {
          // Unknown or unsigned JWT → caller is trying to assume an identity
          // they cannot prove. Reject instead of silently demoting to anon,
          // otherwise the policy engine would see a request with no Bearer
          // header and possibly grant broader access than the forged one.
          throw new UnauthorizedException(coded('ACCESS_TOKEN_INVALID', 'Invalid or expired access token'));
        }
      }
    }

    return this.admit(context, request, {
      projectId: project.id,
      role: isService ? 'service' : 'anon',
      dbRole,
      jwtClaims,
    });
  }

  /** When each project last logged a token with an unconfirmed address (one line per 10 minutes). */
  private readonly unconfirmedLoggedAt = new Map<string, number>();

  /**
   * SEC-1218-7: whether a verified user token must count as no user token, because it names an
   * address that is not confirmed while the project requires confirmation. The project setting
   * is read only for such a token. The native SDK's own-account routes keep the token (see
   * isOwnAccountAuthRoute); EMAIL_VERIFIED_TOKEN_CHECK=log admits it and only logs.
   */
  private async unconfirmedAddressCountsAsAnon(
    request: any,
    projectId: string,
    claims: Record<string, unknown>,
  ): Promise<boolean> {
    if (!claimsCarryUnverifiedEmail(claims)) return false;
    if (isOwnAccountAuthRoute(request.url ?? request.originalUrl)) return false;
    if (!(await requireEmailVerifyMemo.get(this.prisma as any, projectId))) return false;
    const logOnly = emailVerifiedTokenCheckMode(this.config.get<string>(EMAIL_VERIFIED_TOKEN_CHECK_ENV)) === 'log';
    const last = this.unconfirmedLoggedAt.get(projectId) ?? 0;
    if (Date.now() - last > 10 * 60_000) {
      if (this.unconfirmedLoggedAt.size > 10_000) this.unconfirmedLoggedAt.clear();
      this.unconfirmedLoggedAt.set(projectId, Date.now());
      const route = `${request.method} ${request.originalUrl ?? request.url ?? ''}`.split('?')[0];
      this.logger.warn(
        logOnly
          ? `UNCONFIRMED EMAIL TOKEN: project ${projectId} admitted a user token with an unconfirmed address on ${route} — allowed because ${EMAIL_VERIFIED_TOKEN_CHECK_ENV}=log`
          : `Project ${projectId} requires a confirmed email: a user token with an unconfirmed address was treated as the anon key (${route})`,
      );
    }
    return !logOnly;
  }

  /** The key's project and, for a secret key, the key row: one query, as before the cache. */
  private async loadKey(apiKey: string): Promise<KeyLookup> {
    if (isSecretKey(apiKey)) {
      // A secret key (`bf_secret_…`) is looked up by its hash and carries service_role rights;
      // a revoked one is refused like an unknown key.
      const row = await this.prisma.projectSecretKey.findUnique({
        where: { keyHash: hashSecretKey(apiKey) },
        select: { id: true, lastUsedAt: true, revokedAt: true, project: { select: KEY_PROJECT_SELECT } },
      });
      return {
        project: row && !row.revokedAt ? row.project : null,
        secretKey: row && !row.revokedAt ? { id: row.id, lastUsedAt: row.lastUsedAt } : null,
      };
    }
    const project = await this.prisma.project.findFirst({
      where: { OR: [{ anonKey: apiKey }, { serviceKey: apiKey }] },
      select: KEY_PROJECT_SELECT,
    });
    return { project, secretKey: null };
  }

  /**
   * The single exit from canActivate: publish the payload, then check it
   * against the route's declared scope.
   *
   * Both steps belong together. There are two ways out of the key-resolution
   * logic above — the mirrored-key shortcut and the normal path — and a scope
   * check written at only one of them is a hole that reads as covered.
   */
  /**
   * A deactivated project answers its first request by activating itself.
   *
   * Deactivation exists to stop spending memory, connections and backup time
   * on a project nobody calls — not to lock anyone out. So the moment
   * somebody does call, the project comes back: a request carrying a valid
   * project key is the best evidence there is that it is wanted again, and
   * the caller gets their answer rather than an error to go and understand.
   *
   * `updateMany` scoped to the deactivated state makes this safe under a
   * burst: of all the requests that arrive together, exactly one activates it
   * and the rest simply carry on.
   */
  private async wake(projectId: string, keycloakRealm: string): Promise<void> {
    const { count } = await this.prisma.project.updateMany({
      // Never a held project (#314): a deactivation that lands mid-request wins.
      where: { id: projectId, status: 'PAUSED', deactivatedAt: null },
      data: { status: 'ACTIVE', pausedAt: null, idleWarningSentAt: null },
    });
    if (count === 0) return; // another request got there first

    // Stamp the request now rather than waiting for the usage counters to be
    // flushed: until that happens the idle sweep would still read the old
    // stamp and could put the project straight back to sleep.
    await this.prisma.projectUsage
      .updateMany({ where: { projectId }, data: { lastRequestAt: new Date() } })
      .catch(() => undefined);

    await this.prisma.projectActivityLog
      .create({
        data: {
          projectId,
          kind: 'project.updated',
          title: 'Project activated by a request',
          detail:
            'It had been deactivated after a long quiet spell and a request arrived, so it was brought back. ' +
            'Nothing was lost while it was deactivated.',
        },
      })
      .catch(() => undefined);

    this.logger.log(`Project ${projectId} activated by an incoming request`);

    // Deactivation closed sign-in for the project's users; open it again. Not
    // awaited for the same reason as the pooler below — this request does
    // not need the realm, and the next sign-in is seconds away at most.
    void this.keycloak?.enableRealm(keycloakRealm).catch((err: any) =>
      this.logger.warn(`Realm ${keycloakRealm} not re-enabled after activating ${projectId}: ${err?.message ?? err}`),
    );

    // The pooler's configuration is built from the projects that are awake, so
    // it has to be rewritten for direct database connections to work again.
    // Not awaited: this request does not go through the pooler, and making the
    // caller wait for a config reload would be the slowest part of their call.
    void this.pgbouncer?.regenerateConfig().catch((err) =>
      this.logger.warn(`Pooler configuration not rewritten after waking ${projectId}: ${err.message}`),
    );
  }

  /**
   * Record that a server key was used: the dashboard stops revealing the service key once an
   * application uses it, and lists when each secret key was last seen. At most one write per key
   * every five minutes, and never in the request's way.
   */
  private noteKeyUse(apiKey: string, projectId: string, secretKey: { id: string; lastUsedAt: Date | null } | null, serviceLastUsedAt: Date | null): void {
    const stale = (at: Date | null) => !at || Date.now() - at.getTime() > KEY_USE_RESOLUTION_MS;
    try {
      // A cached row keeps its old stamp; bring it up to date with the write
      // below so the requests that follow do not each write it again.
      if (stale(secretKey ? secretKey.lastUsedAt : serviceLastUsedAt)) this.keyCache?.noteKeyUse(apiKey, new Date());
      const write = secretKey
        ? stale(secretKey.lastUsedAt) &&
          this.prisma.projectSecretKey.update({ where: { id: secretKey.id }, data: { lastUsedAt: new Date() } })
        : stale(serviceLastUsedAt) &&
          this.prisma.project.update({ where: { id: projectId }, data: { serviceKeyLastUsedAt: new Date() } });
      if (write) void Promise.resolve(write).catch(() => undefined);
    } catch {
      // Bookkeeping only: it never decides or delays the request.
    }
  }

  private admit(context: ExecutionContext, request: any, payload: ApiKeyPayload): boolean {
    if (request.customDomainProjectId && request.customDomainProjectId !== payload.projectId) {
      throw new ForbiddenException('This domain serves another project. Use the API URL of the project this key belongs to.');
    }
    request.apiKeyPayload = payload;
    // Decided once here, where every admitted request passes, so the data-plane
    // controller and its error filter agree on the dialect the caller speaks.
    request.supabaseCompat = isSupabaseCompat(request.headers ?? {}, process.env, request.query);
    // `?compat=postgrest|platform` chose the dialect; it is not a column filter, so it
    // leaves the query here and no data route reads it as one (#327).
    if (request.query && explicitDialect({}, request.query)) delete request.query[COMPAT_QUERY_PARAM];
    if (typeof request.res?.setHeader === 'function' && /\/rest\/v1\//.test(String(request.originalUrl ?? request.url ?? ''))) {
      request.res.setHeader(DIALECT_HEADER, request.supabaseCompat ? 'postgrest' : 'platform');
    }
    this.assertScope(context, request, payload);
    return true;
  }

  /**
   * Refuse a key that does not carry the authority the route asks for.
   *
   * An unmarked route keeps its present behaviour: this closes the holes it is
   * pointed at without changing every caller at once. Marking a controller
   * 'service' covers the routes written on it later too, which is the point —
   * the dangerous default is the one that has to be stated.
   */
  private assertScope(context: ExecutionContext, request: any, payload: ApiKeyPayload): void {
    const scope = this.reflector.getAllAndOverride<ApiKeyScope>(API_KEY_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!scope || scope === 'anon') return;
    if (payload.role === 'service') return;

    if (scope === 'authenticated' && payload.dbRole === 'authenticated') return;

    const route = `${request.method} ${request.originalUrl ?? request.url ?? ''}`.split('?')[0];

    if (scope === 'authenticated') {
      // An app that writes with a bare anon key and no signed-in user stops
      // working the moment this is enforced. That is the point, but a
      // self-hosted operator who knows they have such an app needs a way to
      // keep it running while they fix it, so the tier can be put in
      // log-only mode. The default is to refuse.
      if (this.config.get<string>('ANON_WRITE_BINDING') === 'log') {
        this.logger.warn(
          `ANON WRITE: project ${payload.projectId} used its public anon key on ${route}, which requires a signed-in user — allowed because ANON_WRITE_BINDING=log`,
        );
        return;
      }
      this.logger.warn(
        `Refused anon key of project ${payload.projectId} on a route requiring a signed-in user (${route})`,
      );
      throw new ForbiddenException(
        'This route requires a signed-in user. Send the end user\'s access token as a Bearer token alongside the anon key, or call it with the service key from your server.',
      );
    }

    this.logger.warn(
      `Refused anon key of project ${payload.projectId} on a service-key route (${route})`,
    );
    throw new ForbiddenException(
      'This route requires the service key and must be called from your server, never from a browser. The anon key is public and cannot be used here.',
    );
  }

  /**
   * Refuse a key used against a project other than its own.
   *
   * A key identifies exactly one project, but most routes also name a project —
   * in the path, the body or the query — and the services act on the one named.
   * Their access check only runs for a dashboard user, so with a key the named
   * project was never compared with the key's. Any project's anon key, which
   * ships inside every browser app and comes free with a sign-up, therefore
   * opened every other project: owner-level SQL, storage, the user directory.
   *
   * Every place a project can be named is checked, not just the first one
   * found, because routes disagree about where they read it from: a path
   * naming the caller's own project with a body naming a victim's must not pass
   * on the strength of the path.
   *
   * Both keys are refused. The anon key always was: it is public, so no
   * legitimate caller holds another project's. The service key was only
   * logged at first, in case an internal tool held one key for several
   * projects — over the days that followed, prod recorded no such caller, so
   * it is refused now too. Set SERVICE_KEY_PROJECT_BINDING=log to go back to
   * logging if a self-hosted deployment turns out to have one.
   */
  /**
   * `x-project-id` is optional; the key alone names the project. A caller that
   * does send it must send the key's own project (#334): a mismatch is a mixed-up
   * configuration (one project's key, another's id) and answers 400 instead of
   * silently serving the key's project.
   */
  private assertProjectHeaderMatchesKey(request: any, keyProjectId: string): void {
    const raw = request.headers?.['x-project-id'];
    if (raw === undefined) return;
    // `/api/p/<id>/…` writes the path's project into both headers itself; the routes
    // that serve it compare x-bf-project with the key in their own dialect.
    if (request.headers?.['x-bf-project'] !== undefined && request.headers['x-bf-project'] === raw) return;
    const value = (Array.isArray(raw) ? raw[0] : String(raw)).trim();
    if (!value) {
      throw new BadRequestException(
        'The x-project-id header is empty. Send the id of the project the API key belongs to, or leave the header out.',
      );
    }
    if (value !== keyProjectId) {
      throw new BadRequestException('x-project-id does not match the API key');
    }
  }

  private assertKeyMatchesTargetProject(
    request: any,
    keyProjectId: string,
    isService: boolean,
  ): void {
    // On the data plane the body and the query string are the caller's own
    // rows and filters: a table with a `projectId` column names no project.
    // Only the path can there, and the data plane has no project in its path.
    const dataPlane = /^\/(api\/)?rest\/v1\//.test(String(request.originalUrl ?? request.url ?? ''));
    const named = [
      request.params?.projectId,
      dataPlane ? undefined : request.body && typeof request.body === 'object' ? request.body.projectId : undefined,
      dataPlane ? undefined : request.query?.projectId,
    ].filter((v): v is string => typeof v === 'string' && v.length > 0);

    // A projectId that is present but not a text (`?projectId[equals]=...`, a JSON object) names no
    // project the check could compare, and it must not slip past it (SEC-1218-25).
    const present = [
      request.params?.projectId,
      dataPlane ? undefined : request.body && typeof request.body === 'object' ? request.body.projectId : undefined,
      dataPlane ? undefined : request.query?.projectId,
    ].filter((v) => v !== undefined && v !== null);
    if (present.some((v) => typeof v !== 'string')) {
      throw new ForbiddenException('projectId must be a text');
    }

    const foreign = named.find((id) => id !== keyProjectId);
    if (!foreign) return;

    const route = `${request.method} ${request.originalUrl ?? request.url ?? ''}`.split('?')[0];

    if (!isService) {
      this.logger.warn(
        `Refused anon key of project ${keyProjectId} used against project ${foreign} (${route})`,
      );
      throw new ForbiddenException('This API key does not belong to the requested project');
    }

    if (this.config.get<string>('SERVICE_KEY_PROJECT_BINDING') === 'log') {
      this.logger.warn(
        `CROSS-PROJECT SERVICE KEY: key of project ${keyProjectId} used against project ${foreign} (${route}) — allowed because SERVICE_KEY_PROJECT_BINDING=log`,
      );
      return;
    }

    this.logger.warn(
      `Refused service key of project ${keyProjectId} used against project ${foreign} (${route})`,
    );
    throw new ForbiddenException('This API key does not belong to the requested project');
  }

  /**
   * Verifies an RS256 JWT against the project's Keycloak realm JWKS. Returns
   * the decoded payload on success, `null` on any failure (bad signature,
   * expired, wrong realm, malformed, etc.).
   *
   * We verify rather than just decode because RLS policies read claims like
   * `auth.uid()` straight from the token — an attacker with a leaked anon key
   * could otherwise mint `{sub: "victim-user-id"}` and impersonate anyone.
   *
   * Signature and issuer are not enough either (SEC-1218-22): the token must come from the
   * realm's `-anon` or `-anon-aal2` client, and an aal2 token counts as aal2 only when the API
   * minted it (see common/auth/project-token-client.ts).
   */
  private async verifyProjectJwt(
    token: string,
    realm: string,
  ): Promise<Record<string, unknown> | null> {
    // Keycloak not answering for the keys (and no earlier keys to check against) is a 503, not a
    // verdict on the token; the token is still never accepted unverified.
    const keyFetch = rememberKeyFetchFailure();
    try {
      const client = this.getJwksClient(realm);
      const expectedIssuer = this.expectedIssuer(realm);

      const payload = await new Promise<Record<string, unknown>>((resolve, reject) => {
        jwt.verify(
          token,
          (header, cb) => {
            if (!header.kid) {
              cb(new Error('JWT missing kid'));
              return;
            }
            client
              .getSigningKey(header.kid)
              .then((key) => cb(null, key.getPublicKey()))
              .catch((err) => {
                keyFetch.note(err);
                cb(err);
              });
          },
          {
            algorithms: ['RS256'],
            issuer: expectedIssuer,
          },
          (err, decoded) => {
            if (err) return reject(err);
            if (!decoded || typeof decoded !== 'object') {
              return reject(new Error('Empty or malformed JWT payload'));
            }
            resolve(decoded as Record<string, unknown>);
          },
        );
      });

      // SEC-1218-22: a token of any other client of the realm (admin-cli, account-console, …)
      // is no user token, and an aal2 token counts as aal2 only when the API minted it.
      const screened = screenProjectToken(
        realm,
        payload,
        {
          azp: azpCheckMode(this.config.get<string>(PROJECT_TOKEN_AZP_CHECK_ENV)),
          aal2: aal2HardeningMode(this.config.get<string>(AAL2_CLIENT_HARDENING_ENV)),
        },
        (what, detail) => this.noteScreened(realm, what, detail),
      );
      if (screened.verdict === 'reject') throw new Error(`issued to an unexpected client (${screened.reason})`);
      return screened.claims;
    } catch (err: any) {
      keyFetch.rethrow();
      this.logger.debug(`JWT verification failed (realm=${realm}): ${err.message}`);
      return null;
    }
  }

  /** When each realm last logged a screened token, per kind (one line per 10 minutes). */
  private readonly screenedLoggedAt = new Map<string, number>();

  private noteScreened(realm: string, what: string, detail: string): void {
    const key = `${realm}/${what}`;
    if (Date.now() - (this.screenedLoggedAt.get(key) ?? 0) < 10 * 60_000) return;
    if (this.screenedLoggedAt.size > 10_000) this.screenedLoggedAt.clear();
    this.screenedLoggedAt.set(key, Date.now());
    const mode =
      what === 'foreign-client'
        ? `${PROJECT_TOKEN_AZP_CHECK_ENV}=${azpCheckMode(this.config.get<string>(PROJECT_TOKEN_AZP_CHECK_ENV))}`
        : `${AAL2_CLIENT_HARDENING_ENV}=${aal2HardeningMode(this.config.get<string>(AAL2_CLIENT_HARDENING_ENV))}`;
    this.logger.warn(`Project token screened (realm=${realm}, SEC-1218-22, ${mode}): ${detail}`);
  }

  private getJwksClient(realm: string): JwksClient {
    const existing = this.jwksByRealm.get(realm);
    if (existing) return existing;

    const base = this.config.get<string>('keycloak.url') || 'http://localhost:8080';
    const jwksUri = `${base.replace(/\/$/, '')}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/certs`;

    const client = new JwksClient({
      jwksUri,
      cache: true,
      cacheMaxAge: 10 * 60 * 1000, // 10 minutes
      rateLimit: true,
      jwksRequestsPerMinute: 10,
      timeout: 5000,
      // Bounded by the Keycloak breaker; serves the last fetched keys while Keycloak does not answer.
      fetcher: keycloakJwksFetcher(),
    });

    this.jwksByRealm.set(realm, client);
    return client;
  }

  private expectedIssuer(realm: string): string {
    // Keycloak stamps `iss` using its *public* URL (what the browser sees),
    // which may differ from the internal container URL we use to fetch JWKS.
    const publicBase =
      this.config.get<string>('keycloak.publicUrl') ||
      this.config.get<string>('keycloak.url') ||
      'http://localhost:8080';
    return `${publicBase.replace(/\/$/, '')}/realms/${realm}`;
  }
}
