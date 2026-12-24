import {
  BadRequestException,
  BadGatewayException,
  CallHandler,
  ConflictException,
  Controller,
  ExecutionContext,
  Get,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
  Post,
  Put,
  Query,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
  UseInterceptors,
  Optional,
} from '@nestjs/common';
import { Observable, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ConfigService } from '@nestjs/config';
import { ProjectsService } from './projects.service';
import { ProjectAuthConfigService } from './project-auth-config.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { ProjectMfaService } from './project-mfa.service';
import { ProjectPasskeyService } from './project-passkey.service';
import { assertEmail, assertName, assertPassword, normalisePhone } from './project-user-input';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { assertPolicyBody } from './project-auth-limits';
import { classifyKeycloakUserError, setRealmPassword } from './project-signup-validation';
import { ProjectAuthUsersService } from './project-auth-users.service';
import { isSwitchedOff, SESSION_REVOKE_ON_CREDENTIAL_CHANGE_ENV } from './project-sdk-auth.service';
import { RedisService } from '../redis/redis.service';
import { rethrowIfKeycloakUnavailable } from '../../common/auth/keycloak-resilience';
import { RevocationStore, revokeSessions, revokeUser } from '../../common/auth/session-revocation';
import { coded } from '../../common/errors/coded';
import { realmRepairCodes } from '../../common/text-codes/screen-text-codes';

const logger = new Logger('ProjectAuth');

/** Between two looks at a realm that answered a server error. */
const REALM_RECHECK_MS = 1_500;

/**
 * Every route here talks to Keycloak, and a raw client failure surfaces in the
 * dashboard as "Internal server error" — which tells the operator nothing and
 * looks the same as a bug in our own code. Translate those failures in one
 * place, so a newly added route cannot forget to. Deliberate HttpExceptions
 * (400/404/409…) pass through untouched.
 */
@Injectable()
export class KeycloakFailureInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((err: any) => {
        if (err instanceof HttpException) return throwError(() => err);

        const status = err?.response?.status ?? err?.responseData?.status ?? err?.status;
        // The Keycloak client reports "Network response was not OK" for every
        // non-2xx reply, a plain 400 included, so that text alone cannot mean the
        // server is unreachable. When it gave us a status, trust the status; only
        // fall back to the message when there is none (a genuine transport fault).
        const unreachable =
          status >= 500 ||
          (!status &&
            /Network response was not OK|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(
              err?.message || '',
            ));
        if (unreachable) {
          // Keep the original around; the translated message loses the cause.
          logger.error(
            `Keycloak unreachable: status=${status ?? 'n/a'} ${err?.message ?? ''}`,
          );
          return throwError(
            () =>
              new BadGatewayException(
                coded('AUTH_REALM_ERROR', "This project's authentication service is currently unavailable (realm error). The realm may need to be repaired or recreated."),
              ),
          );
        }

        // Keycloak refused the request for a reason it can state — repeating
        // that beats a blank 500. Its own text ("Network response was not OK")
        // is useless to an operator, so prefer the errorMessage it returns.
        if (status >= 400) {
          const reason =
            err?.responseData?.errorMessage ||
            err?.responseData?.error_description ||
            err?.responseData?.error;
          logger.warn(`Keycloak rejected the request (${status}): ${reason ?? err?.message}`);
          return throwError(
            () =>
              new HttpException(
                reason || 'The authentication service rejected the request.',
                status,
              ),
          );
        }
        logger.error(`Unexpected auth failure: ${err?.message ?? err}`);
        return throwError(() => err);
      }),
    );
  }
}

const OAUTH_PROVIDERS = [
  'google',
  'microsoft',
  'apple',
  'github',
  'gitlab',
  'linkedin',
  'facebook',
  'twitter',
] as const;
type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

/** Build a Keycloak passwordPolicy string from structured flags. */
function buildPasswordPolicy(p: {
  minLength?: number;
  requireUppercase?: boolean;
  requireLowercase?: boolean;
  requireDigits?: boolean;
  requireSpecial?: boolean;
  historyCount?: number;
  expiryDays?: number;
}): string {
  const parts: string[] = [];
  if (p.minLength && p.minLength > 0) parts.push(`length(${p.minLength})`);
  if (p.requireUppercase) parts.push('upperCase(1)');
  if (p.requireLowercase) parts.push('lowerCase(1)');
  if (p.requireDigits) parts.push('digits(1)');
  if (p.requireSpecial) parts.push('specialChars(1)');
  if (p.historyCount && p.historyCount > 0) parts.push(`passwordHistory(${p.historyCount})`);
  if (p.expiryDays && p.expiryDays > 0) parts.push(`forceExpiredPasswordChange(${p.expiryDays})`);
  return parts.join(' and ');
}

/**
 * The realm policy with its minimum length set to `minLength`, every other rule
 * kept. One minimum for the project (#17): Auth > Policies and Auth > Settings
 * both write it to the realm and to the project's auth config.
 */
export function withPolicyLength(policy: string, minLength: number): string {
  const rest = (policy || '')
    .split(/\s+and\s+/)
    .map((x) => x.trim())
    .filter((x) => x && !/^length\(/.test(x));
  return [`length(${minLength})`, ...rest].join(' and ');
}

/** Parse a Keycloak passwordPolicy string back into structured flags. */
function parsePasswordPolicy(s: string) {
  const str = s || '';
  const num = (re: RegExp) => {
    const m = re.exec(str);
    return m ? parseInt(m[1], 10) : 0;
  };
  return {
    minLength: num(/length\((\d+)\)/),
    requireUppercase: /upperCase\(/.test(str),
    requireLowercase: /lowerCase\(/.test(str),
    requireDigits: /digits\(/.test(str),
    requireSpecial: /specialChars\(/.test(str),
    historyCount: num(/passwordHistory\((\d+)\)/),
    expiryDays: num(/forceExpiredPasswordChange\((\d+)\)/),
  };
}

/**
 * The project's user directory and realm configuration.
 *
 * Every route here is administration: listing and deleting users, resetting
 * passwords, revoking sessions, rewriting the auth config and the identity
 * providers. None of it has a legitimate caller in a browser, and the anon key
 * that browsers carry is public — so the whole controller is service-key only.
 *
 * Reached with a dashboard JWT this is unchanged; the owner still manages their
 * users from the panel. End-user flows (sign-up, sign-in, password-reset
 * requests) live on ProjectSdkAuthController and stay public.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('projects/:projectId/auth')
@UseGuards(JwtOrApiKeyGuard)
@ServiceKeyOnly()
@UseInterceptors(KeycloakFailureInterceptor)
export class ProjectAuthController {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly keycloak: KeycloakAdminService,
    private readonly authConfigService: ProjectAuthConfigService,
    private readonly configService: ConfigService,
    private readonly activity: ProjectActivityService,
    private readonly mfa: ProjectMfaService,
    private readonly passkeys?: ProjectPasskeyService,
    @Optional() private readonly authUsers?: ProjectAuthUsersService,
    // Ended sessions are recorded so their access tokens stop working on the REST API (#445).
    @Optional() private readonly redis?: RedisService,
  ) {}

  private async recordRevocation(write: (store: RevocationStore) => Promise<void>): Promise<void> {
    if (!this.redis) return;
    // Never fails the request; logged as an error, since the REST API keeps taking those access tokens.
    await write(this.redis.durable()).catch((err) => logger.error(`Could not record a revoked session: ${err?.message ?? err}`));
  }

  /**
   * #585: a password set from the dashboard or with the service key ends every session the user
   * had (Keycloak's, and their access tokens on the REST API through the revocation record).
   * None is kept: the caller is an administrator, not one of the user's sessions.
   * `SESSION_REVOKE_ON_CREDENTIAL_CHANGE=off` keeps them, as for the user's own password change.
   * Best effort once the password is set: a failure is logged, never reported as a failed reset.
   */
  private async setPasswordAndEndSessions(realm: string, userId: string, password: string): Promise<void> {
    await setRealmPassword(this.keycloak, realm, userId, password, (message) => new BadRequestException({ message, code: 'weak_password' }));
    if (isSwitchedOff(this.configService?.get?.<string>(SESSION_REVOKE_ON_CREDENTIAL_CHANGE_ENV))) return;
    // Tokens issued up to the start of this second, as the user's own reset does.
    const cutoff = Math.floor(Date.now() / 1000) * 1000 - 1;
    try {
      await this.keycloak.logoutAllUserSessions(realm, userId);
    } catch (err: any) {
      logger.warn(`Password set, but the sessions of ${userId} in realm "${realm}" could not be ended: ${err?.message ?? err}`);
    }
    await this.recordRevocation((store) => revokeUser(store, realm, userId, cutoff));
  }

  private usersTable(): ProjectAuthUsersService {
    if (!this.authUsers) throw new BadRequestException(coded('AUTH_USERS_NOT_AVAILABLE', 'The auth.users table is not available'));
    return this.authUsers;
  }

  /**
   * #328: the read-only `auth.users` copy of this project's end users in its database.
   * Off by default. `enabled` and when the last full copy ran, the row count, and what
   * holds the name now (`absent`, `table`, or `other` for a view that blocks it).
   */
  @Get('users-table')
  async getUsersTable(@Param('projectId') projectId: string, @CurrentUser() user?: JwtPayload) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    return this.usersTable().status(project.id);
  }

  /** `{ enabled: true }` creates the table and copies every user; `false` stops writing (nothing is dropped). */
  @Put('users-table')
  async setUsersTable(
    @Param('projectId') projectId: string,
    @Body() body: { enabled?: unknown },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    await this.projectsService.assertOwnerOrAdmin(project.teamId, user?.sub);
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    return this.usersTable().setEnabled(project.id, body.enabled);
  }

  /** Copies every user of the realm into `auth.users` now (also runs hourly while on). */
  @Post('users-table/backfill')
  async backfillUsersTable(@Param('projectId') projectId: string, @CurrentUser() user?: JwtPayload) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    await this.projectsService.assertOwnerOrAdmin(project.teamId, user?.sub);
    const status = await this.usersTable().status(project.id);
    if (!status.enabled) throw new BadRequestException(coded('AUTH_USERS_OFF', 'Turn the auth.users table on first'));
    return this.usersTable().backfill(project.id);
  }

  @Get()
  async getRealmInfo(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    return this.keycloak.getRealmInfo(project.keycloakRealm);
  }

  /** `?search=` (e-mail, username or name), `?first=` and `?max=` (≤ 500, default 100) page the list. */
  @Get('users')
  async listUsers(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
    @Query('search') search?: string,
    @Query('first') first?: string,
    @Query('max') max?: string,
    @Query('email') email?: string,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const num = (v?: string) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
    return this.keycloak.listUsers(project.keycloakRealm, {
      search: typeof search === 'string' ? search.slice(0, 200) : undefined,
      email: typeof email === 'string' && email.trim() ? email.slice(0, 320) : undefined,
      first: num(first),
      max: num(max),
    });
  }

  @Get('users/:userId')
  async getUser(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const realm = project.keycloakRealm;
    const [detail, providers, sessions] = await Promise.all([
      this.keycloak.getRealmUserById(realm, userId),
      this.keycloak.listUserFederatedIdentities(realm, userId).catch((): string[] => []),
      this.keycloak.listUserSessions(realm, userId).catch((): any[] => []),
    ]);
    if (!detail) throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    // "Email" is always an available login method; linked OAuth providers add to it.
    const sessTimes = (sessions as any[]).map((s) => s.lastAccess || s.start || 0);
    const lastSignIn = sessTimes.length ? Math.max(...sessTimes) || null : null;
    // Second-factor state: enrolled, and whether enrollment is required at the next sign-in.
    const mfa = await this.mfa.status(projectId, userId).catch(() => null);
    return { ...detail, providers: ['email', ...providers], sessions, lastSignIn, sessionCount: sessions.length, mfa };
  }

  @Get('users/:userId/sessions')
  async listUserSessions(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    return this.keycloak.listUserSessions(project.keycloakRealm, userId);
  }

  @Delete('users/:userId/sessions/:sessionId')
  async revokeUserSession(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @Param('sessionId') sessionId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.revokeUserSession(project.keycloakRealm, sessionId);
    await this.recordRevocation((store) => revokeSessions(store, project.keycloakRealm, [sessionId]));
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `Auth session revoked: ${userId}`,
      detail: `session ${sessionId.slice(0, 8)}`,
    });
    return result;
  }

  @Post('users/:userId/logout')
  async logoutUser(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.logoutAllUserSessions(project.keycloakRealm, userId);
    await this.recordRevocation((store) => revokeUser(store, project.keycloakRealm, userId));
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `Auth user signed out of all sessions: ${userId}`,
    });
    return result;
  }

  @Post('users/:userId/send-recovery')
  async sendRecovery(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.sendUserActionsEmail(project.keycloakRealm, userId, ['UPDATE_PASSWORD']);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_PASSWORD_RESET,
      title: `Password recovery email sent: ${userId}`,
    });
    return result;
  }

  @Post('users/:userId/send-verification')
  async sendVerification(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.sendUserActionsEmail(project.keycloakRealm, userId, ['VERIFY_EMAIL']);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `Verification email sent: ${userId}`,
    });
    return result;
  }

  // ── Realm-wide sessions ──
  @Get('sessions')
  async listRealmSessions(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    return this.keycloak.listRealmSessions(project.keycloakRealm);
  }

  @Delete('sessions/:sessionId')
  async revokeRealmSession(
    @Param('projectId') projectId: string,
    @Param('sessionId') sessionId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.revokeUserSession(project.keycloakRealm, sessionId);
    await this.recordRevocation((store) => revokeSessions(store, project.keycloakRealm, [sessionId]));
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `Auth session revoked`,
      detail: `session ${sessionId.slice(0, 8)}`,
    });
    return result;
  }

  @Post('users/:userId/require-mfa')
  async requireMfa(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @Body() body: { enabled?: boolean },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const enabled = body?.enabled !== false;
    const result = await this.keycloak.setUserRequiredAction(
      project.keycloakRealm,
      userId,
      'CONFIGURE_TOTP',
      enabled,
    );
    // The Keycloak required action covers the hosted login; the SDK sign-in
    // clears it to complete the password grant, so the request is kept on
    // our side too, where the SDK flow reads and (when enforced) honours it.
    await this.mfa.setEnrollmentRequired(projectId, userId, enabled);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `MFA enrollment ${enabled ? 'required' : 'cleared'}: ${userId}`,
    });
    return result;
  }

  // ── MFA ──
  /**
   * Every enrolled factor, wherever it lives: Keycloak credentials (hosted
   * login, `source: 'keycloak'`) and authenticator apps enrolled through the
   * SDK (`source: 'basefyio'`).
   */
  @Get('mfa')
  async listMfaUsers(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const [fromKeycloak, fromApp] = await Promise.all([
      this.keycloak.listMfaUsers(project.keycloakRealm),
      this.mfa.listEnrolled(projectId),
    ]);
    type Factor = { id: string; type: string; userLabel: string | null; createdDate: number | null; source: 'keycloak' | 'basefyio' };
    type Entry = { id: string; email: string; firstName: string; lastName: string; factors: Factor[] };
    const byUser = new Map<string, Entry>(
      fromKeycloak.map((u: any) => [
        u.id as string,
        { ...u, factors: (u.factors as Factor[]).map((f) => ({ ...f, source: 'keycloak' as const })) },
      ]),
    );
    for (const row of fromApp) {
      const factor: Factor = {
        id: `app-totp-${row.keycloakUserId}`,
        type: 'totp',
        userLabel: 'Authenticator app',
        createdDate: row.verifiedAt ? row.verifiedAt.getTime() : null,
        source: 'basefyio',
      };
      const existing = byUser.get(row.keycloakUserId);
      if (existing) {
        existing.factors.push(factor);
        continue;
      }
      const kcUser = await this.keycloak
        .getRealmUserById(project.keycloakRealm, row.keycloakUserId)
        .catch(() => null);
      byUser.set(row.keycloakUserId, {
        id: row.keycloakUserId,
        email: kcUser?.email ?? '',
        firstName: kcUser?.firstName ?? '',
        lastName: kcUser?.lastName ?? '',
        factors: [factor],
      });
    }
    return Array.from(byUser.values());
  }

  /** Reset an authenticator app enrolled through the SDK (the person re-enrolls at next sign-in). */
  @Delete('users/:userId/mfa')
  async removeAppMfa(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.mfa.disable(projectId, userId, { force: true });
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `MFA authenticator reset: ${userId}`,
    });
    return result;
  }

  // ── Anonymous users ──
  /**
   * Delete anonymous users whose sessions have long expired. Dry-run reports
   * the count without deleting. One page (500) per call.
   */
  @Post('anonymous/purge')
  async purgeAnonymousUsers(
    @Param('projectId') projectId: string,
    @Body() body: { olderThanDays?: number; dryRun?: boolean },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const olderThanDays = Math.max(1, Math.floor(Number(body?.olderThanDays) || 30));
    const dryRun = body?.dryRun === true;
    const result = await this.keycloak.purgeAnonymousUsers(
      project.keycloakRealm,
      olderThanDays,
      500,
      dryRun,
    );
    if (!dryRun && result.deleted > 0) {
      await this.activity.append(projectId, {
        userId: user?.sub,
        kind: ProjectActivityKind.AUTH_USER_DELETED,
        title: `Anonymous users purged: ${result.deleted}`,
        detail: `older than ${olderThanDays} days`,
      });
    }
    return { ...result, olderThanDays, dryRun };
  }

  @Delete('users/:userId/credentials/:credentialId')
  async removeCredential(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @Param('credentialId') credentialId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.removeUserCredential(project.keycloakRealm, userId, credentialId);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `MFA factor removed: ${userId}`,
    });
    return result;
  }

  // ── Policies (brute-force + password) ──
  @Get('policies')
  async getPolicies(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const [p, cfg] = await Promise.all([
      this.keycloak.getRealmPolicies(project.keycloakRealm),
      this.authConfigService.getOrCreate(projectId),
    ]);
    return this.policiesView(p, cfg);
  }

  /** Policies with the one project minimum: the larger of the realm's and the config's (#17). */
  private policiesView(p: { passwordPolicy: string } & Record<string, any>, cfg: { minPasswordLength?: number }) {
    const password = parsePasswordPolicy(p.passwordPolicy);
    password.minLength = Math.max(password.minLength || 0, Number(cfg?.minPasswordLength) || 0);
    return { ...p, password };
  }

  @Put('policies')
  async updatePolicies(
    @Param('projectId') projectId: string,
    @Body() body: Record<string, any>,
    @CurrentUser() user?: JwtPayload,
  ) {
    assertPolicyBody(body);
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const update: Record<string, any> = {};
    for (const k of [
      'bruteForceProtected',
      'permanentLockout',
      'failureFactor',
      'waitIncrementSeconds',
      'maxFailureWaitSeconds',
    ]) {
      if (body[k] !== undefined) update[k] = body[k];
    }
    if (body.revokeRefreshToken !== undefined) {
      // On: each refresh token works once and a reused one is refused (max reuse 0).
      update.revokeRefreshToken = body.revokeRefreshToken === true;
      update.refreshTokenMaxReuse = 0;
    }
    if (body.password) update.passwordPolicy = buildPasswordPolicy(body.password);
    await this.keycloak.updateRealmPolicies(project.keycloakRealm, update);
    if (body.password?.minLength !== undefined) {
      // The same minimum for the SDK sign-up path (Settings shows this value).
      await this.authConfigService.update(projectId, { minPasswordLength: body.password.minLength }, user?.sub);
    }
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_CONFIG_UPDATED,
      title: 'Authentication policies updated',
    });
    const [p, cfg] = await Promise.all([
      this.keycloak.getRealmPolicies(project.keycloakRealm),
      this.authConfigService.getOrCreate(projectId),
    ]);
    return this.policiesView(p, cfg);
  }

  @Post('users')
  async createUser(
    @Param('projectId') projectId: string,
    @Body() body: { email: string; password: string; firstName?: string; lastName?: string; id?: string },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const email = assertEmail(body.email);
    const cfg = await this.authConfigService.getOrCreate(projectId);
    assertPassword(body.password, cfg.minPasswordLength);
    const firstName = assertName(body.firstName, 'First name');
    const lastName = assertName(body.lastName, 'Last name');
    // An id may be given to keep a user's identity when moving them from another
    // project (rows elsewhere point at it); it has to be a UUID. It used to be
    // ignored, and the user came back under a fresh id.
    if (body.id !== undefined && !(typeof body.id === 'string' && UUID_RE.test(body.id))) {
      throw new BadRequestException('id must be a UUID');
    }
    // Enforce one account per email in the project's auth realm (the SDK signup
    // path already does this; the dashboard "Add User" path did not, which let
    // duplicate emails accumulate).
    const existing = await this.keycloak.findUserInRealm(project.keycloakRealm, email);
    if (existing) {
      throw new ConflictException(coded('PROJECT_USER_EMAIL_TAKEN', 'A user with this email already exists in this project'));
    }
    const created = await this.keycloak
      .createUser(project.keycloakRealm, { ...body, email, firstName, lastName })
      .catch(async (err: unknown) => {
        // Name the rule a refused password misses, as the public sign-up does (#319).
        const policies = await Promise.resolve()
          .then(() => this.keycloak.getRealmPolicies(project.keycloakRealm))
          .catch(() => null);
        const known = classifyKeycloakUserError(err, { password: body.password, passwordPolicy: policies?.passwordPolicy });
        if (known?.code === 'weak_password') throw new BadRequestException({ message: known.message, code: known.code });
        throw err;
      });
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_CREATED,
      title: `Auth user created: ${body.email}`,
    });
    return created;
  }

  @Patch('users/:userId')
  async updateUser(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @Body()
    body: {
      firstName?: string;
      lastName?: string;
      email?: string;
      enabled?: boolean;
      phoneNumber?: string;
      phoneVerified?: boolean;
      password?: string;
    },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const { password, ...clean } = { ...(body ?? {}) };
    if (body.email !== undefined) clean.email = assertEmail(body.email);
    if (body.phoneNumber !== undefined) clean.phoneNumber = normalisePhone(body.phoneNumber) ?? '';
    if (body.firstName !== undefined) clean.firstName = assertName(body.firstName, 'First name');
    if (body.lastName !== undefined) clean.lastName = assertName(body.lastName, 'Last name');
    // #585: a password sent here used to be dropped without a word while the answer said
    // "User updated". It is set the way reset-password sets it, sessions included.
    if (password !== undefined) {
      const cfg = await this.authConfigService.getOrCreate(projectId);
      assertPassword(password, cfg.minPasswordLength);
    }
    await this.keycloak.updateRealmUser(project.keycloakRealm, userId, clean);
    if (password !== undefined) await this.setPasswordAndEndSessions(project.keycloakRealm, userId, password as string);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_UPDATED,
      title: `Auth user updated: ${userId}`,
      detail: Object.keys(body).join(', '),
    });
    return { message: 'User updated' };
  }

  @Post('users/:userId/reset-password')
  async resetUserPassword(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @Body() body: { newPassword: string },
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const cfg = await this.authConfigService.getOrCreate(projectId);
    assertPassword(body?.newPassword, cfg.minPasswordLength);
    await this.setPasswordAndEndSessions(project.keycloakRealm, userId, body.newPassword);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_PASSWORD_RESET,
      title: `Auth user password reset: ${userId}`,
    });
    return { message: 'Password reset successfully' };
  }

  @Delete('users/:userId')
  async deleteUser(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const result = await this.keycloak.deleteUser(project.keycloakRealm, userId);
    await this.mfa.forgetUser(projectId, userId).catch(() => undefined);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_USER_DELETED,
      title: `Auth user deleted: ${userId}`,
    });
    return result;
  }

  @Get('config')
  async getConfig(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    await this.projectsService.findOne(projectId, user?.sub);
    return this.authConfigService.getOrCreate(projectId);
  }

  @Put('config')
  async updateConfig(
    @Param('projectId') projectId: string,
    @Body() body: Record<string, any>,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    if (body && 'passkeyEnabled' in body) {
      // The realm first, the flag after: a realm that refused the change leaves nothing saved.
      if (!this.passkeys) throw new BadRequestException(coded('PASSKEYS_NOT_AVAILABLE', 'Passkeys are not available'));
      await this.passkeys.applySwitch(project, body.passkeyEnabled);
    }
    const updated = await this.authConfigService.update(projectId, body, user?.sub);
    if (body?.minPasswordLength !== undefined && project.keycloakRealm) {
      // One minimum (#17): Keycloak enforces it on every password it sets.
      const current = await this.keycloak.getRealmPolicies(project.keycloakRealm);
      await this.keycloak.updateRealmPolicies(project.keycloakRealm, {
        passwordPolicy: withPolicyLength(current.passwordPolicy, updated.minPasswordLength),
      });
    }
    // The setting is stored here but the lifetime is Keycloak's to apply; without this
    // write every realm kept the 1800 s it was created with, whatever the setting said.
    // Applied only when the request changed it; 0 = signed in until sign-out.
    const lifespan = body?.tokenExpirySeconds === undefined ? NaN : Number(updated.tokenExpirySeconds);
    if (Number.isFinite(lifespan) && lifespan >= 0 && project.keycloakRealm) {
      await this.keycloak
        .setRealmAccessTokenLifespan(project.keycloakRealm, lifespan)
        .catch((err: any) =>
          logger.warn(`Token lifetime not applied to realm "${project.keycloakRealm}": ${err?.message ?? err}`),
        );
    }
    // SEC-1218-7: Keycloak's own sign-up page follows the setting.
    if (body?.allowSignup !== undefined && project.keycloakRealm) {
      await this.applyRegistrationAllowed(project.keycloakRealm, updated.allowSignup !== false);
    }
    return updated;
  }

  @Put('providers/:provider')
  async saveProvider(
    @Param('projectId') projectId: string,
    @Param('provider') provider: string,
    @Body() body: { clientId: string; clientSecret?: string; enabled: boolean; trustEmail?: boolean },
    @CurrentUser() user?: JwtPayload,
  ) {
    if (body?.trustEmail !== undefined && typeof body.trustEmail !== 'boolean') {
      throw new BadRequestException('trustEmail must be a boolean');
    }
    if (!OAUTH_PROVIDERS.includes(provider as OAuthProvider)) {
      throw new BadRequestException(coded('AUTH_PROVIDER_UNSUPPORTED', `Unsupported provider: ${provider}`, { provider }));
    }
    const p = provider as OAuthProvider;
    const project = await this.projectsService.findOne(projectId, user?.sub);
    if (body?.enabled) {
      // Without both, nothing reaches the sign-in service while the setting reads "enabled".
      const stored: Record<string, any> = await this.authConfigService.getRaw(projectId);
      if (!body.clientId || !(body.clientSecret || stored[`${p}ClientSecret`])) {
        throw new BadRequestException(coded('AUTH_PROVIDER_INCOMPLETE', 'Turning on a sign-in provider needs its client ID and client secret'));
      }
    }
    const redirectUri = this.providerRedirectUri(projectId, p);
    const cap = `${p.charAt(0).toUpperCase()}${p.slice(1)}`;
    const enabledField = `${p}Enabled`;
    const clientIdField = `${p}ClientId`;
    const secretField = `${p}ClientSecret`;

    const updateData: Record<string, any> = {
      [enabledField]: body.enabled,
      [clientIdField]: body.clientId,
    };
    if (body.clientSecret) {
      updateData[secretField] = body.clientSecret;
    }

    const updated = await this.authConfigService.update(
      projectId,
      updateData,
      user?.sub,
    );

    if (body.enabled && body.clientId) {
      const rawCfg = await this.authConfigService.getRaw(projectId);
      const secret = (rawCfg as any)[secretField];
      if (secret) {
        await this.keycloak.upsertIdentityProvider(
          project.keycloakRealm, p, body.clientId, secret, redirectUri,
          // Omitted: keep the provider's current choice (new providers trust the address).
          body.trustEmail === undefined ? {} : { trustEmail: body.trustEmail },
        );
      }
    } else if (!body.enabled) {
      await this.keycloak.deleteIdentityProvider(project.keycloakRealm, p);
    }

    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_CONFIG_UPDATED,
      title: `OAuth provider updated: ${cap}`,
      detail: body.enabled ? 'Enabled' : 'Disabled',
      metadata: { provider: p, enabled: body.enabled },
    });

    return updated;
  }

  @Get('providers')
  async listProviders(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    // The OAuth flow brokers through Keycloak (kc_idp_hint), so the redirect URI
    // the user must whitelist in their Google/GitHub OAuth app is Keycloak's
    // broker endpoint — NOT the app callback. Returning the app callback here
    // is what made every provider fail with redirect_uri_mismatch.
    const publicKcUrl = (
      this.configService.get<string>('keycloak.publicUrl') ||
      this.configService.get<string>('keycloak.url') ||
      ''
    ).replace(/\/+$/, '');
    const callbackUrls = OAUTH_PROVIDERS.reduce<Record<string, string>>((acc, p) => {
      acc[p] = `${publicKcUrl}/realms/${project.keycloakRealm}/broker/${p}/endpoint`;
      return acc;
    }, {});

    return {
      callbackUrls,
      providers: await this.keycloak.listIdentityProviders(project.keycloakRealm),
    };
  }

  /**
   * Brings the project's realm up to date. A realm that is gone is made again; one that exists but
   * keeps failing while the sign-in server is fine is replaced only with `{ "resetUsers": true }`,
   * because its users do not come along.
   */
  @Post('repair')
  async repairRealm(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
    @Body() body?: { resetUsers?: unknown },
  ) {
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const realmName = project.keycloakRealm;

    const state = await this.realmState(realmName);
    if (state === 'broken' && body?.resetUsers !== true) {
      throw new ConflictException({
        statusCode: 409,
        code: 'realm_reset_required',
        message:
          'The authentication realm of this project exists but does not work. Replacing it removes every user of the project. Send { "resetUsers": true } to replace it.',
      });
    }
    if (state !== 'healthy') await this.projectsService.assertOwnerOrAdmin(project.teamId, user?.sub);
    const healthy = state === 'healthy';
    if (healthy) {
      // A healthy realm can still predate the GoTrue facade: no claim mappers, no aal2
      // client, a token lifetime that ignores the setting. Bring those up to date here,
      // which is what makes this route the one to run after upgrading.
      const problems = await this.keycloak.ensureRealmGoTrueCompat(realmName);
      // Social sign-in without Keycloak pages: names optional, VERIFY_PROFILE off, providers
      // trusting Google/GitHub addresses (idempotent).
      for (const p of await this.keycloak.ensureSocialLoginProfile(realmName)) problems.push(`social sign-in: ${p}`);
      await this.applyTokenLifespan(projectId, realmName);
      const cfg = await this.authConfigService.getOrCreate(projectId);
      if (!(await this.applyRegistrationAllowed(realmName, cfg.allowSignup !== false))) {
        problems.push('registration page: not brought in line with the sign-up setting');
      }
      return {
        message: problems.length
          ? `Realm is healthy; GoTrue compatibility repaired with problems: ${problems.join('; ')}`
          : 'Realm is healthy; GoTrue compatibility verified',
        realm: realmName,
        problems,
        ...realmRepairCodes(problems),
      };
    }

    // Provision a FRESH realm under a new name and repoint the project at it. We
    // don't try to delete the old realm — a corrupt one can be undeletable via
    // the API; it's left orphaned and unused. The project's API keys are
    // unchanged, so the REST/apikey surface keeps working; only Keycloak users
    // (SDK signup/signin identities) are reset.
    const base = realmName.replace(/-r[a-z0-9]+$/, '');
    const newRealm = `${base}-r${Date.now().toString(36)}`;
    const signup = await this.authConfigService.getOrCreate(projectId);
    await this.keycloak.createRealm(newRealm, { registrationAllowed: signup.allowSignup !== false });
    await this.keycloak.createClients(newRealm);
    await this.keycloak.ensureRealmGoTrueCompat(newRealm);
    await this.applyTokenLifespan(projectId, newRealm);
    const problems = await this.applyStoredAuthSettings(project, newRealm);
    await this.projectsService.updateKeycloakRealm(projectId, newRealm);

    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.AUTH_CONFIG_UPDATED,
      title: 'Authentication realm re-provisioned',
      detail: `Realm "${realmName}" was unhealthy; project repointed to fresh realm "${newRealm}"`,
    });

    return {
      message: problems.length
        ? `Realm re-provisioned; save these settings again: ${problems.join('; ')}`
        : 'Realm re-provisioned',
      realm: newRealm,
      previousRealm: realmName,
      problems,
      ...realmRepairCodes(problems),
    };
  }

  private providerRedirectUri(projectId: string, provider: OAuthProvider): string {
    return `${this.configService.get<string>('publicApiUrl')}/rest/v1/auth/callback/${projectId}/${provider}`;
  }

  /**
   * What the project already set up and a new realm does not know: the password minimum, the social
   * sign-in providers and passkeys. The dashboard goes on showing them as on, so without this a repair
   * left them on in name only. One that fails does not stop the others; what failed is returned.
   */
  private async applyStoredAuthSettings(
    project: { id: string; name?: string | null },
    realmName: string,
  ): Promise<string[]> {
    const cfg: Record<string, any> = await this.authConfigService.getRaw(project.id);
    const problems: string[] = [];
    const step = async (what: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (err: any) {
        logger.warn(`${what} not applied to new realm "${realmName}": ${err?.message ?? err}`);
        problems.push(what);
      }
    };
    if (cfg.minPasswordLength) {
      await step('password minimum', async () => {
        const current = await this.keycloak.getRealmPolicies(realmName);
        await this.keycloak.updateRealmPolicies(realmName, {
          passwordPolicy: withPolicyLength(current.passwordPolicy, cfg.minPasswordLength),
        });
      });
    }
    for (const p of OAUTH_PROVIDERS) {
      const [clientId, secret] = [cfg[`${p}ClientId`], cfg[`${p}ClientSecret`]];
      if (!cfg[`${p}Enabled`] || !clientId || !secret) continue;
      await step(`${p} sign-in`, () =>
        this.keycloak.upsertIdentityProvider(realmName, p, clientId, secret, this.providerRedirectUri(project.id, p)),
      );
    }
    const passkeys = this.passkeys;
    if (cfg.passkeyEnabled && passkeys) {
      await step('passkeys', () => passkeys.applySwitch({ id: project.id, name: project.name, keycloakRealm: realmName }, true));
    }
    return problems;
  }

  /**
   * `broken` only for a realm that answered a server error three times while the sign-in server itself
   * is healthy. A server that is slow, restarting or refusing calls says nothing about the realm: that is
   * a 503 to try again, since a repair during an outage once meant a new, empty realm.
   */
  private async realmState(realmName: string): Promise<'healthy' | 'missing' | 'broken'> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.keycloak.getRealmInfo(realmName);
        return 'healthy';
      } catch (err: any) {
        rethrowIfKeycloakUnavailable(err);
        await this.keycloak.assertHealthy();
        // Any other failure to look the realm up is thrown as it is.
        const status = err?.response?.status ?? err?.responseData?.status;
        if (!(status >= 500)) {
          if ((await this.keycloak.getRealmState(realmName)) === 'missing') return 'missing';
          throw err;
        }
        if (attempt === 3) return 'broken';
        await new Promise((resolve) => setTimeout(resolve, REALM_RECHECK_MS));
      }
    }
  }

  /** The realm's registration page set to the project's allowSignup (SEC-1218-7). Best-effort: false when it failed. */
  private async applyRegistrationAllowed(realmName: string, allowed: boolean): Promise<boolean> {
    try {
      await this.keycloak.setRealmRegistrationAllowed(realmName, allowed);
      return true;
    } catch (err: any) {
      logger.warn(`Registration page not set to ${allowed} on realm "${realmName}": ${err?.message ?? err}`);
      return false;
    }
  }

  /** The stored tokenExpirySeconds, written to the realm. Best-effort. */
  private async applyTokenLifespan(projectId: string, realmName: string): Promise<void> {
    try {
      const cfg = await this.authConfigService.getOrCreate(projectId);
      const lifespan = Number(cfg.tokenExpirySeconds);
      if (Number.isFinite(lifespan) && lifespan >= 0) {
        await this.keycloak.setRealmAccessTokenLifespan(realmName, lifespan);
      }
    } catch (err: any) {
      logger.warn(`Token lifetime not applied to realm "${realmName}": ${err?.message ?? err}`);
    }
  }
}
