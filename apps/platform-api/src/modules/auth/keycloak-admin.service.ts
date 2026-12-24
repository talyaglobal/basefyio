import {
  Injectable,
  Logger,
  Optional,
  OnModuleDestroy,
  OnModuleInit,
  InternalServerErrorException,
  ConflictException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import KcAdminClient from '@keycloak/keycloak-admin-client';
import { v4 as uuid } from 'uuid';
import { randomBytes } from 'crypto';
import axios from 'axios';
import { realmSmtpServer } from '../email/smtp-options';
import { RedisService } from '../redis/redis.service';
import {
  platformRevocationTtlSeconds,
  recordEndedPlatformSessions,
  refusePlatformSession,
} from '../../common/auth/platform-session-revocation';
import { emitAuthUserEvent } from '../../common/events/function-event-hooks';
import {
  classifyKeycloakError,
  guardKeycloakAdminClient,
  installKeycloakGuard,
  isKeycloakCircuitClosed,
  isKeycloakUnavailable,
  keycloakAdminRequestOptions,
  MASTER_REALM,
  rethrowIfKeycloakUnavailable,
  withKeycloakCallOptions,
  withLongKeycloakTimeout,
} from '../../common/auth/keycloak-resilience';
import {
  AAL2_CLIENT_HARDENING_ENV,
  AAL2_MINT_MAPPER,
  aal2HardeningMode,
} from '../../common/auth/project-token-client';
import { isMigrationWorkerProcess } from '../source-migration/worker/migration-worker-mode';
import { coded } from '../../common/errors/coded';

export interface ProjectClients {
  anonKey: string;
  serviceKey: string;
}

/** The part of a Keycloak user an import writes. `id` is kept as given. */
export interface ImportedRealmUser {
  id: string;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  enabled: boolean;
  emailVerified: boolean;
  createdTimestamp?: number;
  /** Custom attributes, each a list of strings (`app_metadata` / `user_metadata` carry one JSON document). */
  attributes?: Record<string, string[]>;
}

export interface ImportedRealmUserResult {
  action: 'ADDED' | 'SKIPPED';
  username: string;
  /** The id the user has in the realm now: the given one when added, the existing user's when skipped. */
  id: string;
}

type SupportedIdpProvider =
  | 'google'
  | 'microsoft'
  | 'apple'
  | 'github'
  | 'gitlab'
  | 'linkedin'
  | 'facebook'
  | 'twitter';

/**
 * Social sign-in that must never stop on a Keycloak page (customer report, realm kb-payfyio_cloud).
 *
 * Keycloak 24's declarative User Profile requires firstName and lastName, and the
 * VERIFY_PROFILE required action shows the "Update account information" page to any user who
 * lacks one. GitHub sends a single `name` (often one word, sometimes none), so first sign-ins
 * through GitHub landed on that page. A project realm therefore keeps the names optional,
 * VERIFY_PROFILE off and the first-broker-login review off. Email stays as Keycloak declares it.
 */
export const OPTIONAL_PROFILE_ATTRIBUTES = ['firstName', 'lastName'] as const;

/** Providers that only hand over an address they have verified: Google, and GitHub's primary address. */
export const VERIFIED_EMAIL_PROVIDERS = ['google', 'github'] as const;

/** IdP config key recording that the project turned "trust email" off in the panel; the heal respects it. */
export const TRUST_EMAIL_CHOICE_KEY = 'basefyioTrustEmail';

/**
 * First-login flow that links a provider to an existing account with the same address without
 * asking (idp-create-user-if-unique, then idp-auto-link, both ALTERNATIVE). SEC-1218-8: only
 * providers that hand over an address they verified use it (identityProviderLinkPolicy), and the
 * OAuth callback refuses a link it made into an account whose address was never confirmed.
 */
export const AUTO_LINK_FLOW_ALIAS = 'auto-link-broker';

/** The executions of AUTO_LINK_FLOW_ALIAS, in order, each ALTERNATIVE. */
export const AUTO_LINK_FLOW_EXECUTIONS = ['idp-create-user-if-unique', 'idp-auto-link'] as const;

/**
 * Keycloak's built-in first-login flow (present in every realm, 24 and 26). A new address gets a
 * new account without any page; an address that already has an account is linked only after the
 * person proves it is theirs: "add to existing account", then the link Keycloak mails to that
 * account's address or that account's password (and its OTP, if it has one). Its Review Profile
 * step is turned off by ensureSocialLoginProfile.
 */
export const CONFIRM_LINK_FLOW_ALIAS = 'first broker login';

/**
 * SEC-1218-8: how a project provider treats the address it hands over. Google and GitHub verify
 * it (Google sends only verified addresses, Keycloak takes GitHub's primary one): "trust email"
 * on and auto-link, unless the project turned trust off. Every other provider lets its users set
 * an address they never proved (Microsoft Entra, Facebook, X, GitLab, LinkedIn; Apple is kept
 * with them for now), so trust is off and an existing account is never linked without proof.
 */
export function identityProviderLinkPolicy(
  alias: string,
  trustChoice?: string | null,
): { trustEmail: boolean; firstBrokerLoginFlowAlias: string } {
  const verifiedByProvider = (VERIFIED_EMAIL_PROVIDERS as readonly string[]).includes(alias);
  return verifiedByProvider && trustChoice !== 'false'
    ? { trustEmail: true, firstBrokerLoginFlowAlias: AUTO_LINK_FLOW_ALIAS }
    : { trustEmail: false, firstBrokerLoginFlowAlias: CONFIRM_LINK_FLOW_ALIAS };
}

/**
 * The User Profile document with firstName/lastName no longer required. `changed` is false when
 * nothing had to change, so the caller can skip the write.
 */
export function relaxUserProfileNames(profile: any): { changed: boolean; profile: any } {
  if (!profile || !Array.isArray(profile.attributes)) return { changed: false, profile };
  let changed = false;
  const attributes = profile.attributes.map((attr: any) => {
    if (!attr || !(OPTIONAL_PROFILE_ATTRIBUTES as readonly string[]).includes(attr.name)) return attr;
    if (attr.required === undefined || attr.required === null) return attr;
    changed = true;
    const { required: _required, ...rest } = attr;
    return rest;
  });
  return { changed, profile: changed ? { ...profile, attributes } : profile };
}

/**
 * An identity provider representation brought up to date: the first-login flow and "trust
 * email" of identityProviderLinkPolicy (Google/GitHub: auto-link and trust unless the project
 * turned trust off; every other provider: trust off and the confirm-link flow, SEC-1218-8), and
 * for Google/GitHub no fixed `prompt`/`max_age` in its config — Keycloak forwards the app's own
 * `prompt` to the provider only when the provider config sets none, so the default now rides on
 * each authorization URL. Per realm and idempotent: ensureSocialLoginProfile applies it to every
 * provider of a realm (realm creation, provider save, POST /projects/:id/auth/repair).
 */
export function healIdentityProviderRepresentation(idp: any): { changed: boolean; idp: any } {
  if (!idp || typeof idp !== 'object') return { changed: false, idp };
  const alias = String(idp.alias ?? '');
  const verifiedEmail = (VERIFIED_EMAIL_PROVIDERS as readonly string[]).includes(alias);
  const config: Record<string, string> = { ...(idp.config ?? {}) };
  const next: any = { ...idp, config };
  let changed = false;
  const policy = identityProviderLinkPolicy(alias, config[TRUST_EMAIL_CHOICE_KEY]);
  if (next.firstBrokerLoginFlowAlias !== policy.firstBrokerLoginFlowAlias) {
    next.firstBrokerLoginFlowAlias = policy.firstBrokerLoginFlowAlias;
    changed = true;
  }
  if (next.trustEmail !== policy.trustEmail) {
    next.trustEmail = policy.trustEmail;
    changed = true;
  }
  if (verifiedEmail) {
    for (const key of ['prompt', 'max_age']) {
      if (key in config) {
        delete config[key];
        changed = true;
      }
    }
  }
  return { changed, idp: changed ? next : idp };
}

/**
 * Attribute importers that copy the provider's name claims onto the user at first sign-in.
 * Google's OIDC claims map one to one. GitHub has only `name`, which Keycloak's GitHub
 * provider already splits into first and last name (one word: first name only), so it needs no
 * mapper — and with the names optional a missing part no longer stops the sign-in.
 */
export function socialNameMappers(alias: string): Array<{
  name: string;
  identityProviderAlias: string;
  identityProviderMapper: string;
  config: Record<string, string>;
}> {
  if (alias !== 'google') return [];
  return [
    ['given_name', 'firstName'],
    ['family_name', 'lastName'],
  ].map(([claim, attribute]) => ({
    name: `${claim}-to-${attribute}`,
    identityProviderAlias: alias,
    identityProviderMapper: 'oidc-user-attribute-idp-mapper',
    config: { syncMode: 'IMPORT', claim, 'user.attribute': attribute },
  }));
}

/**
 * Puts the login time Keycloak keeps on every user session into the access token as
 * `auth_time`. Refreshing keeps the original value, so a refreshed token does not look like a
 * fresh sign-in.
 */
const AUTH_TIME_MAPPER = {
  name: 'auth_time',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usersessionmodel-note-mapper',
  config: {
    'user.session.note': 'AUTH_TIME',
    'claim.name': 'auth_time',
    'jsonType.label': 'long',
    'id.token.claim': 'true',
    'access.token.claim': 'true',
    'userinfo.token.claim': 'false',
  },
};

/**
 * The claims a GoTrue client expects in an access token, produced by the
 * project's public clients (docs/specs/supabase-compat-auth.md §5).
 *
 * `app_metadata` and `user_metadata` are JSON user attributes copied verbatim;
 * `role` is what RLS reads as `auth.role()`, `aal` what `getAuthenticatorAssuranceLevel()`
 * reads, `aud` the audience supabase-js checks, `phone` the user's phoneNumber attribute.
 * The aal2 client is identical except for `aal` and the `amr` list.
 */
function jsonAttributeMapper(name: string) {
  return {
    name,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-usermodel-attribute-mapper',
    config: {
      'user.attribute': name,
      'claim.name': name,
      'jsonType.label': 'JSON',
      'id.token.claim': 'true',
      'access.token.claim': 'true',
      'userinfo.token.claim': 'true',
      multivalued: 'false',
      'aggregate.attrs': 'false',
    },
  };
}

function hardcodedClaimMapper(name: string, value: string, jsonType: 'String' | 'JSON' = 'String') {
  return {
    name,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-hardcoded-claim-mapper',
    config: {
      'claim.name': name,
      'claim.value': value,
      'jsonType.label': jsonType,
      'id.token.claim': 'true',
      'access.token.claim': 'true',
      'userinfo.token.claim': 'true',
    },
  };
}

const AUTHENTICATED_AUDIENCE_MAPPER = {
  name: 'aud-authenticated',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-audience-mapper',
  config: {
    'included.custom.audience': 'authenticated',
    'id.token.claim': 'false',
    'access.token.claim': 'true',
  },
};

const PHONE_CLAIM_MAPPER = {
  name: 'phone',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usermodel-attribute-mapper',
  config: {
    'user.attribute': 'phoneNumber',
    'claim.name': 'phone',
    'jsonType.label': 'String',
    'id.token.claim': 'true',
    'access.token.claim': 'true',
    'userinfo.token.claim': 'true',
    multivalued: 'false',
    'aggregate.attrs': 'false',
  },
};

export type AssuranceLevel = 'aal1' | 'aal2';

/** The GoTrue claim mappers of one public client; `aal2` adds the `amr` list. */
export function goTrueClientMappers(aal: AssuranceLevel) {
  return [
    jsonAttributeMapper('app_metadata'),
    jsonAttributeMapper('user_metadata'),
    hardcodedClaimMapper('role', 'authenticated'),
    hardcodedClaimMapper('aal', aal),
    ...(aal === 'aal2' ? [hardcodedClaimMapper('amr', '[{"method":"totp"}]', 'JSON')] : []),
    AUTHENTICATED_AUDIENCE_MAPPER,
    PHONE_CLAIM_MAPPER,
  ];
}

/** `${realm}-anon` for aal1 sessions, `${realm}-anon-aal2` for sessions that passed a second factor. */
export function realmPublicClientId(realmName: string, aal: AssuranceLevel = 'aal1'): string {
  return aal === 'aal2' ? `${realmName}-anon-aal2` : `${realmName}-anon`;
}

export interface PlatformSignInMethods {
  authProvider: 'local' | 'google' | 'github';
  signOnMethod: 'local' | 'google' | 'github';
  linkedProviders: Array<'google' | 'github'>;
}

/** What one row of the management user list shows from Keycloak. */
export interface PlatformUserListSnapshot extends PlatformSignInMethods {
  isActive: boolean;
}

/** Sign-in method of a platform user from its linked providers and the admin override attribute. */
export function platformSignInMethods(
  providers: string[],
  attrs: Record<string, string[]> | undefined,
): PlatformSignInMethods {
  const linkedProviders: Array<'google' | 'github'> = [];
  if (providers.includes('google')) linkedProviders.push('google');
  if (providers.includes('github')) linkedProviders.push('github');
  const linked: 'local' | 'google' | 'github' = linkedProviders.includes('google')
    ? 'google'
    : linkedProviders.includes('github')
      ? 'github'
      : 'local';
  const override = String(attrs?.kb_auth_provider_override?.[0] || '').toLowerCase();
  if (override === 'google' || override === 'github' || override === 'local') {
    return { authProvider: override, signOnMethod: linked, linkedProviders };
  }
  return { authProvider: linked, signOnMethod: linked, linkedProviders };
}

/** What `app_metadata` says about a user nothing else has been recorded for. */
export const DEFAULT_APP_METADATA = { provider: 'email', providers: ['email'] };

export interface MintedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: string;
}

/** Client attribute behind "Always use lightweight access token" (Keycloak 23+). */
const LIGHTWEIGHT_ACCESS_TOKEN = 'client.use.lightweight.access.token.enabled';

/**
 * Realm settings that differ between a brand-new project and a realm rebuilt for an existing one.
 * New projects: 8-character minimum and single-use refresh tokens (revoke on use, no reuse).
 */
export function newRealmPolicyDefaults(newProject: boolean): {
  passwordPolicy: string;
  revokeRefreshToken?: boolean;
  refreshTokenMaxReuse?: number;
} {
  if (!newProject) return { passwordPolicy: 'length(6)' };
  return { passwordPolicy: 'length(8)', revokeRefreshToken: true, refreshTokenMaxReuse: 0 };
}

@Injectable()
export class KeycloakAdminService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KeycloakAdminService.name);
  private client!: KcAdminClient;

  constructor(
    private readonly config: ConfigService,
    // Records ended dashboard sessions so their access tokens stop at once (SEC-61); optional so
    // the service can be built by hand without Redis (tests, scripts).
    @Optional() private readonly redis?: RedisService,
  ) {
    // Every axios call to Keycloak (this service's and HttpService's default instance) gets a
    // timeout and the circuit breaker.
    installKeycloakGuard(axios, config);
  }

  /**
   * Who wants to hear about a realm user being created, changed or deleted through this
   * service (#328: the per-project `auth.users` copy). Listeners run after the change
   * succeeded, never block it and never make it fail.
   */
  private readonly realmUserListeners: Array<(realm: string, userId: string, kind: 'upsert' | 'delete') => void> = [];

  onRealmUserChanged(listener: (realm: string, userId: string, kind: 'upsert' | 'delete') => void): void {
    this.realmUserListeners.push(listener);
  }

  /** Tells the listeners; also called after a sign-in that may have created the user (social login). */
  realmUserChanged(realm: string, userId: string | undefined | null, kind: 'upsert' | 'delete'): void {
    if (!userId || !realm || this.realmUserListeners.length === 0) return;
    for (const listener of this.realmUserListeners) {
      try {
        listener(realm, userId, kind);
      } catch (err: any) {
        this.logger.warn(`Realm user listener failed: ${err?.message ?? err}`);
      }
    }
  }

  /**
   * Retry an async operation with exponential backoff.
   * Retries on network errors / 5xx responses (transient); throws immediately on 4xx (permanent).
   */
  private async withRetry<T>(
    label: string,
    fn: () => Promise<T>,
    maxAttempts = 3,
    baseDelayMs = 1000,
  ): Promise<T> {
    let lastErr: any;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err: any) {
        lastErr = err;
        const status = err?.response?.status ?? err?.status;
        // Don't retry client errors (4xx) – they won't resolve on retry
        if (status && status >= 400 && status < 500) {
          throw err;
        }
        // Nor a Keycloak that did not answer in time or whose circuit is open: retrying only
        // holds the caller longer. A refused connection is still retried.
        if (isKeycloakUnavailable(err) && err.reason !== 'unreachable' && err.reason !== 'bad_gateway') {
          throw err;
        }
        if (attempt < maxAttempts) {
          const delay = baseDelayMs * Math.pow(2, attempt - 1);
          this.logger.warn(
            `${label}: attempt ${attempt}/${maxAttempts} failed (${err.message}), retrying in ${delay}ms…`,
          );
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
    this.logger.error(`${label}: all ${maxAttempts} attempts failed`);
    throw lastErr;
  }

  private bootstrap: Promise<void> = Promise.resolve();
  private stopped = false;
  private ready = false;

  /**
   * Builds the admin client and starts the start-up steps (sign in, master realm settings,
   * platform clients) in the background: the API starts and serves everything that does not
   * need Keycloak even while Keycloak is down or not answering. Every admin call signs in on
   * its own (ensureAuth), so until Keycloak answers those calls fail with 503.
   */
  async onModuleInit() {
    this.client = guardKeycloakAdminClient(
      new KcAdminClient({
        baseUrl: this.config.get<string>('keycloak.url'),
        requestOptions: keycloakAdminRequestOptions(),
      }),
      (usedToken) => this.renewAdminClient(usedToken),
    );
    this.retryAdminCallsWithNewToken();
    // The migration worker signs in on first use (ensureAuth) and runs none of the platform start-up steps
    // (master realm, platform client, identity providers, realm SMTP): those belong to the api.
    this.bootstrap = isMigrationWorkerProcess() ? Promise.resolve() : this.bootstrapInBackground();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.signInTokenTimer);
    if (this.adminRetryInterceptor !== null) axios.interceptors.response.eject(this.adminRetryInterceptor);
    this.adminRetryInterceptor = null;
  }

  /** Settles when the start-up steps have run (tests, tools). Never rejects. */
  whenReady(): Promise<void> {
    return this.bootstrap;
  }

  /** Whether the start-up steps have completed against Keycloak. */
  isReady(): boolean {
    return this.ready;
  }

  private async bootstrapInBackground(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      if (this.stopped) return;
      try {
        await this.authenticate();
        break;
      } catch (err: any) {
        const delayMs = Math.min(60_000, 2_000 * 2 ** Math.min(attempt - 1, 5));
        this.logger.warn(
          `Keycloak sign-in at start-up failed (attempt ${attempt}: ${String(err?.message ?? err).slice(0, 160)}); retrying in ${delayMs / 1000} s`,
        );
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs).unref?.());
      }
    }
    this.logger.log('Keycloak admin client initialized');
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['sign-in client tokens', () => this.ensureSignInClientFullTokens()],
      ['master realm lifespans', () => this.ensureRealmTokenLifespan()],
      ['auto-link flow', () => this.ensureAutoLinkFlow('master')],
      ['platform OAuth client', () => this.ensurePlatformOAuthClient()],
      ['platform offline access', () => this.ensurePlatformClientOfflineAccess()],
      ['platform identity providers', () => this.ensurePlatformIdentityProviders()],
      ['realm SMTP', () => this.ensureRealmSmtp()],
    ];
    for (const [name, step] of steps) {
      if (this.stopped) return;
      try {
        await step();
      } catch (err: any) {
        this.logger.warn(`Keycloak start-up step "${name}" failed: ${String(err?.message ?? err).slice(0, 160)}`);
      }
    }
    this.ready = true;
    // Keycloak may be upgraded while this process runs, and that is when the setting changes.
    this.signInTokenTimer = setInterval(() => void this.ensureFullSignInTokens(), KeycloakAdminService.SIGN_IN_TOKEN_CHECK_MS);
    this.signInTokenTimer.unref?.();
  }

  private static readonly SIGN_IN_TOKEN_CHECK_MS = 5 * 60_000;
  private signInTokenTimer?: NodeJS.Timeout;
  private signInTokenCheck: Promise<void> | null = null;

  /**
   * Makes sure the platform sign-in client issues full access tokens (see ensureSignInClientFullTokens).
   * Runs at start-up, every five minutes, and when a sign-in returns a token without `sub`; callers
   * that arrive together share one check. Never throws.
   */
  ensureFullSignInTokens(): Promise<void> {
    this.signInTokenCheck ??= (async () => {
      try {
        await this.ensureAuth();
        await this.ensureSignInClientFullTokens();
      } catch (err: any) {
        this.logger.warn(`Could not check the sign-in client's token settings: ${String(err?.message ?? err).slice(0, 160)}`);
      }
    })().finally(() => {
      this.signInTokenCheck = null;
    });
    return this.signInTokenCheck;
  }

  /**
   * With KEYCLOAK_REALM_SMTP=true and the platform on SMTP, every realm gets the
   * same server, so the mail Keycloak sends itself — the password reset and
   * verification links of its login pages — can leave too. Off by default:
   * realms keep whatever they had. Idempotent; never fails the boot.
   */
  private async ensureRealmSmtp(): Promise<void> {
    const smtp = realmSmtpServer(this.config);
    if (!smtp) return;
    try {
      const realms = await this.client.realms.find();
      let updated = 0;
      for (const realm of realms) {
        const current = (realm.smtpServer ?? {}) as Record<string, string>;
        const same = Object.keys(smtp).every((k) => k === 'password' || String(current[k] ?? '') === String(smtp[k]));
        if (same && current.host) continue;
        await this.client.realms.update({ realm: realm.realm! }, { smtpServer: smtp });
        updated++;
      }
      if (updated) this.logger.log(`SMTP settings written to ${updated} realm(s)`);
    } catch (err: any) {
      this.logger.warn(`Could not write SMTP settings to the realms: ${err?.message ?? err}`);
    }
  }

  /**
   * Platform sign-in is a password grant on the master realm's admin client
   * (keycloak.adminClientId, admin-cli), and every guarded route reads `sub` and
   * `email` from that token. Keycloak 25+ creates admin-cli with lightweight
   * access tokens, and its 26.0.0 migration switches them on for existing
   * realms too: those tokens carry neither claim, so nobody could use the
   * dashboard. Turn it back off — only when it is on, so a Keycloak 24 server
   * (where it never is) sees no write. Never fails the boot.
   *
   * The same migration gives the client its full scope. A full token of the admin account then lists the
   * admin roles of every realm and, with some hundred realms, no longer fits a request header: every admin call is
   * answered 431, this repair included. So the `roles` scope, which writes that list, goes first, and
   * the lightweight setting stays on until it is gone. Keycloak looks the rights up by the account; Keycloak 24
   * never put the list in these tokens either. Switching the full scope off instead makes Keycloak 26 check each
   * right against the client's scope, which takes minutes on a large server.
   */
  private async ensureSignInClientFullTokens(): Promise<void> {
    const clientId = this.config.get<string>('keycloak.adminClientId') || 'admin-cli';
    try {
      const [c] = await this.client.clients.find({ realm: 'master', clientId });
      const attributes = (c?.attributes ?? {}) as Record<string, string>;
      if (!c?.id) return;
      if (c.fullScopeAllowed === true) {
        const scopes = await this.client.clients.listDefaultClientScopes({ realm: 'master', id: c.id });
        const roles = scopes.find((scope) => scope.name === 'roles');
        if (roles?.id) {
          await this.client.clients.delDefaultClientScope({ realm: 'master', id: c.id, clientScopeId: roles.id });
          this.logger.log(`Role list taken out of the access tokens of "${clientId}" (it grows with every realm)`);
        }
      }
      if (String(attributes[LIGHTWEIGHT_ACCESS_TOKEN]) !== 'true') return;
      await this.client.clients.update(
        { realm: 'master', id: c.id },
        { ...c, attributes: { ...attributes, [LIGHTWEIGHT_ACCESS_TOKEN]: 'false' } },
      );
      this.logger.log(`Lightweight access tokens switched off on "${clientId}" (platform sign-in needs sub and email)`);
    } catch (err: any) {
      this.logger.warn(`Could not check the token settings of "${clientId}": ${err?.message ?? err}`);
    }
  }

  private async ensureRealmTokenLifespan() {
    try {
      const realm = await this.client.realms.findOne({ realm: 'master' });
      const updates: Record<string, unknown> = {};
      if (realm && realm.accessTokenLifespan && realm.accessTokenLifespan < 1800) {
        updates.accessTokenLifespan = 1800;
      }
      if (realm && !realm.loginWithEmailAllowed) {
        updates.loginWithEmailAllowed = true;
      }
      // Keep sessions alive for 30 days so users stay logged in until explicit logout.
      // SSO session idle = 30 days (how long a session survives without activity).
      // SSO session max  = 30 days (absolute cap regardless of activity).
      // Offline session idle = 30 days (refresh tokens for CLI / long-lived sessions).
      const THIRTY_DAYS = 30 * 24 * 60 * 60; // 2_592_000 seconds
      if (!realm?.ssoSessionIdleTimeout || realm.ssoSessionIdleTimeout < THIRTY_DAYS) {
        updates.ssoSessionIdleTimeout = THIRTY_DAYS;
      }
      if (!realm?.ssoSessionMaxLifespan || realm.ssoSessionMaxLifespan < THIRTY_DAYS) {
        updates.ssoSessionMaxLifespan = THIRTY_DAYS;
      }
      if (!realm?.offlineSessionIdleTimeout || realm.offlineSessionIdleTimeout < THIRTY_DAYS) {
        updates.offlineSessionIdleTimeout = THIRTY_DAYS;
      }
      if (Object.keys(updates).length > 0) {
        await this.client.realms.update({ realm: 'master' }, updates);
        this.logger.log('Master realm settings updated');
      }
    } catch (err) {
      this.logger.warn('Could not update realm settings', err);
    }
  }

  private static AUTO_LINK_FLOW_ALIAS = AUTO_LINK_FLOW_ALIAS;

  /**
   * The auto-link first-login flow (AUTO_LINK_FLOW_EXECUTIONS, each ALTERNATIVE). The platform
   * realm's providers and the project providers identityProviderLinkPolicy gives it use it.
   */
  async ensureAutoLinkFlow(realmName: string): Promise<string> {
    const alias = KeycloakAdminService.AUTO_LINK_FLOW_ALIAS;
    try {
      const baseUrl = this.config.get<string>('keycloak.url');
      const adminToken = await this.getAdminAccessToken();
      const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
      const authBase = `${baseUrl}/admin/realms/${realmName}/authentication`;

      const { data: flows } = await axios.get(`${authBase}/flows`, { headers });
      const existing = flows.find((f: any) => f.alias === alias);

      if (existing) {
        const { data: executions } = await axios.get(
          `${authBase}/flows/${alias}/executions`, { headers },
        );
        const complete = AUTO_LINK_FLOW_EXECUTIONS.every((p) => executions.some((e: any) => e.providerId === p));

        if (complete) {
          this.logger.log(`Flow "${alias}" already correct`);
          return alias;
        }

        this.logger.log(`Flow "${alias}" has wrong executions, fixing...`);
        for (const exec of executions) {
          try {
            await axios.delete(`${authBase}/executions/${exec.id}`, { headers });
          } catch { /* ignore */ }
        }
      } else {
        this.logger.log(`Creating "${alias}" flow...`);
        await axios.post(`${authBase}/flows`, {
          alias,
          description: 'Auto-link brokered accounts to existing accounts with same email',
          providerId: 'basic-flow',
          topLevel: true,
          builtIn: false,
        }, { headers });
      }

      for (const provider of AUTO_LINK_FLOW_EXECUTIONS) {
        await axios.post(`${authBase}/flows/${alias}/executions/execution`, { provider }, { headers });
      }

      const { data: executions } = await axios.get(
        `${authBase}/flows/${alias}/executions`, { headers },
      );
      for (const exec of executions) {
        await axios.put(`${authBase}/flows/${alias}/executions`, {
          ...exec,
          requirement: 'ALTERNATIVE',
        }, { headers });
      }

      const { data: finalExecs } = await axios.get(`${authBase}/flows/${alias}/executions`, { headers });
      this.logger.log(
        `Flow "${alias}" final: ${finalExecs.map((e: any) => `${e.providerId}=${e.requirement}`).join(', ')}`,
      );
    } catch (err: any) {
      this.logger.error(
        `FAILED to ensure auto-link flow for "${realmName}": ${err.response?.data?.errorMessage || err.response?.data?.error || err.message}`,
      );
    }
    return alias;
  }

  // The admin token is a password grant against the master realm, which is the most expensive thing Keycloak does
  // (password hashing, about a CPU-second under load). It used to be fetched on every admin call, so one sign-in
  // paid for several of them. It is now kept until shortly before it expires and shared by concurrent callers.
  private adminToken: { value: string; expiresAt: number } | null = null;
  private adminTokenInflight: Promise<string> | null = null;
  private static readonly ADMIN_TOKEN_SAFETY_MS = 15_000;

  /** A new admin token that is refused as well is not a lost session: no further sign-in for this long. */
  private static readonly ADMIN_RENEW_PAUSE_MS = 5_000;
  private adminTokenIssuedAt = 0;
  private adminClientIssuedAt = 0;
  private adminRetryInterceptor: number | null = null;

  /**
   * Admin tokens are kept until shortly before they expire (30 minutes). When Keycloak restarts and
   * loses its sessions it refuses them with 401 long before that, and every admin call would fail until
   * then. A refused admin request signs in again and is sent once more; Keycloak checks the token before
   * it does anything, so nothing runs twice. Only requests to the admin API that carry this service's own
   * token are touched.
   */
  private retryAdminCallsWithNewToken(): void {
    const use = axios.interceptors?.response?.use;
    if (this.adminRetryInterceptor !== null || typeof use !== 'function') return;
    const adminBase = `${String(this.config.get<string>('keycloak.url') ?? '').replace(/\/+$/, '')}/admin/`;
    const retry = async (err: any) => {
      const cfg = err?.config;
      if (err?.response?.status !== 401 || !cfg || cfg.adminTokenRenewed || !String(cfg.url ?? '').startsWith(adminBase)) throw err;
      const used = /^Bearer (.+)$/.exec(String(cfg.headers?.Authorization ?? ''))?.[1];
      if (!used || !this.issuedAdminTokens.includes(used)) throw err;
      if (this.adminToken?.value === used) {
        if (Date.now() - this.adminTokenIssuedAt < KeycloakAdminService.ADMIN_RENEW_PAUSE_MS) throw err;
        this.adminToken = null;
      }
      const fresh = await this.getAdminAccessToken();
      cfg.headers.Authorization = `Bearer ${fresh}`;
      return axios.request({ ...cfg, adminTokenRenewed: true } as any);
    };
    // A call with its own validateStatus receives the 401 as an answer, not as an error; when there is
    // nothing to retry it gets that same answer back.
    this.adminRetryInterceptor = axios.interceptors.response.use((res) => {
      if (res?.status !== 401) return res;
      return retry({ config: res.config, response: res }).catch((err: any) => {
        if (err?.response === res) return res;
        throw err;
      });
    }, retry);
  }

  /** The last tokens getAdminAccessToken() handed out: a request may still carry the one before the current. */
  private issuedAdminTokens: string[] = [];

  /** For the admin client: true when it now holds another token than the one that was refused. */
  private async renewAdminClient(usedToken: string): Promise<boolean> {
    if (this.client.accessToken === usedToken) {
      if (Date.now() - this.adminClientIssuedAt < KeycloakAdminService.ADMIN_RENEW_PAUSE_MS) return false;
      this.adminClientValidUntil = 0;
    }
    await this.ensureAuth();
    return this.client.accessToken !== usedToken;
  }

  private async getAdminAccessToken(): Promise<string> {
    const cached = this.adminToken;
    if (cached && cached.expiresAt - Date.now() > KeycloakAdminService.ADMIN_TOKEN_SAFETY_MS) return cached.value;
    if (this.adminTokenInflight) return this.adminTokenInflight;
    const baseUrl = this.config.get<string>('keycloak.url');
    const params = new URLSearchParams({
      grant_type: 'password',
      client_id: this.config.get<string>('keycloak.adminClientId')!,
      username: this.config.get<string>('keycloak.adminUser')!,
      password: this.config.get<string>('keycloak.adminPassword')!,
    });
    this.adminTokenInflight = axios
      .post(`${baseUrl}/realms/master/protocol/openid-connect/token`, params.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      .then(({ data }) => {
        const ttlMs = Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 0;
        // A token with no usable lifetime is used once and not kept.
        this.adminToken = ttlMs > 0 ? { value: data.access_token, expiresAt: Date.now() + ttlMs } : null;
        this.adminTokenIssuedAt = Date.now();
        this.issuedAdminTokens = [data.access_token as string, ...this.issuedAdminTokens].slice(0, 3);
        return data.access_token as string;
      })
      .finally(() => {
        this.adminTokenInflight = null;
      });
    return this.adminTokenInflight;
  }

  private async ensurePlatformOAuthClient() {
    try {
      const clientId = this.getPlatformOAuthClientId();
      const publicApiUrl = this.config.get<string>('publicApiUrl') || 'http://localhost:4000';
      const appUrl = this.config.get<string>('appUrl') || 'http://localhost:3000';
      const callbackUrl = `${publicApiUrl}/api/auth/oauth/callback`;
      const appOrigin = (() => {
        try {
          return new URL(appUrl).origin;
        } catch {
          return 'http://localhost:3000';
        }
      })();

      const redirectUris = Array.from(
        new Set([
          callbackUrl,
          `${appOrigin}/*`,
          `${appOrigin}/login`,
          'http://localhost:3000/*',
          'http://localhost:3000/login',
          'http://127.0.0.1:3000/*',
          'http://127.0.0.1:3000/login',
        ]),
      );
      const webOrigins = Array.from(
        new Set([
          appOrigin,
          'http://localhost:3000',
          'http://127.0.0.1:3000',
          publicApiUrl,
          '+',
        ]),
      );

      /** Keycloak requires explicit post-logout URIs (wildcards on redirectUris are not enough). */
      const postLogoutUris = new Set<string>([
        `${appOrigin}/login`,
        'http://localhost:3000/login',
        'http://127.0.0.1:3000/login',
      ]);
      const extraRaw = this.config.get<string>('keycloak.postLogoutRedirectUrisExtra') || '';
      for (const part of extraRaw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
        postLogoutUris.add(part);
      }
      const postLogoutRedirectUris = Array.from(postLogoutUris).join('##');

      const existing = await this.client.clients.find({ realm: 'master', clientId });
      if (existing.length > 0) {
        const prev = existing[0];
        const attributes = {
          ...(prev.attributes || {}),
          'post.logout.redirect.uris': postLogoutRedirectUris,
        };
        await this.client.clients.update(
          { realm: 'master', id: prev.id! },
          {
            ...prev,
            clientId,
            publicClient: true,
            standardFlowEnabled: true,
            directAccessGrantsEnabled: false,
            redirectUris,
            webOrigins,
            attributes,
          },
        );
        this.logger.log('Platform OAuth client updated');
      } else {
        await this.client.clients.create({
          realm: 'master',
          clientId,
          publicClient: true,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          redirectUris,
          webOrigins,
          attributes: {
            'post.logout.redirect.uris': postLogoutRedirectUris,
          },
        });
        this.logger.log('Platform OAuth client created');
      }
    } catch (err: any) {
      this.logger.warn(`Could not ensure platform OAuth client: ${err.message}`);
    }
  }

  /**
   * `basefyio login` asks the platform client (and, after a password
   * confirmation, the sign-in client admin-cli) for scope offline_access, so the
   * CLI gets a session of its own. Keycloak issues one only when the client
   * carries the offline_access client scope and the user holds the
   * offline_access role (through the realm's default roles). Both are
   * Keycloak's defaults; this puts back whichever is missing and writes nothing
   * otherwise. Without them the CLI falls back to the dashboard session.
   * Never fails the boot.
   */
  async ensurePlatformClientOfflineAccess(): Promise<void> {
    const realm = 'master';
    // The platform client (silent browser round trip) and the dashboard
    // password sign-in's client (password confirmation on /cli-authorize).
    const clientIds = Array.from(
      new Set([this.getPlatformOAuthClientId(), this.config.get<string>('keycloak.adminClientId') || 'admin-cli']),
    );
    try {
      for (const clientId of clientIds) {
        const [client] = await this.client.clients.find({ realm, clientId });
        if (!client?.id) continue;
        const [defaults, optionals] = await Promise.all([
          this.client.clients.listDefaultClientScopes({ realm, id: client.id }),
          this.client.clients.listOptionalClientScopes({ realm, id: client.id }),
        ]);
        const hasScope = [...(defaults ?? []), ...(optionals ?? [])].some((s) => s.name === 'offline_access');
        if (hasScope) continue;
        const scopes = await this.client.clientScopes.find({ realm });
        const offline = (scopes ?? []).find((s) => s.name === 'offline_access');
        if (offline?.id) {
          await this.client.clients.addOptionalClientScope({ realm, id: client.id, clientScopeId: offline.id });
          this.logger.log(`Optional client scope offline_access added to "${clientId}" (CLI sessions)`);
        } else {
          this.logger.warn('Master realm has no offline_access client scope; CLI logins share the dashboard session');
        }
      }

      const realmRep = await this.client.realms.findOne({ realm });
      const defaultRoleId = realmRep?.defaultRole?.id;
      if (defaultRoleId) {
        const composites = await this.client.roles.getCompositeRolesForRealm({ realm, id: defaultRoleId });
        if (!(composites ?? []).some((r) => r.name === 'offline_access')) {
          const role = await this.client.roles.findOneByName({ realm, name: 'offline_access' });
          if (role?.id) {
            await this.client.roles.createComposite({ realm, roleId: defaultRoleId }, [role]);
            this.logger.log('Role offline_access added to the master realm default roles (CLI sessions)');
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Could not check offline access for CLI sessions: ${err?.message ?? err}`);
    }
  }

  private async ensurePlatformIdentityProviders() {
    const flowAlias = KeycloakAdminService.AUTO_LINK_FLOW_ALIAS;
    const baseUrl = this.config.get<string>('keycloak.url');
    const adminToken = await this.getAdminAccessToken();
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const idpBase = `${baseUrl}/admin/realms/master/identity-provider/instances`;

    const providers = [
      {
        alias: 'google',
        providerId: 'google',
        envId: 'oauth.googleClientId',
        envSecret: 'oauth.googleClientSecret',
        scope: 'openid email profile',
        // Account chooser + fresh auth (avoids wrong-account SSO with Keycloak broker).
        extraConfig: { prompt: 'select_account login', max_age: '0' },
      },
      {
        alias: 'github',
        providerId: 'github',
        envId: 'oauth.githubClientId',
        envSecret: 'oauth.githubClientSecret',
        scope: 'user:email',
        extraConfig: { prompt: 'login', max_age: '0' },
      },
    ];

    for (const p of providers) {
      const clientId = this.config.get<string>(p.envId);
      const clientSecret = this.config.get<string>(p.envSecret);
      if (!clientId || !clientSecret) continue;

      const idpBody = {
        alias: p.alias,
        providerId: p.providerId,
        enabled: true,
        trustEmail: true,
        firstBrokerLoginFlowAlias: flowAlias,
        config: { clientId, clientSecret, defaultScope: p.scope, ...p.extraConfig },
      };

      try {
        const existing = await axios.get(`${idpBase}/${p.alias}`, { headers }).catch((err) => {
          rethrowIfKeycloakUnavailable(err);
          return null;
        });
        if (existing?.data) {
          await axios.put(`${idpBase}/${p.alias}`, idpBody, { headers });
          this.logger.log(`Platform ${p.alias} IdP updated`);
        } else {
          await axios.post(idpBase, idpBody, { headers });
          this.logger.log(`Platform ${p.alias} IdP created`);
        }
      } catch (err: any) {
        this.logger.error(`Could not configure platform ${p.alias} IdP: ${err.response?.data?.errorMessage || err.message}`);
      }
    }
  }

  getPlatformOAuthClientId(): string {
    return this.config.get<string>('platformKeycloakClientId') || 'kolaybase-platform';
  }

  getEnabledPlatformProviders(): string[] {
    const result: string[] = [];
    if (this.config.get<string>('oauth.googleClientId')) result.push('google');
    if (this.config.get<string>('oauth.githubClientId')) result.push('github');
    return result;
  }

  private async authenticate() {
    await this.client.auth({
      username: this.config.get<string>('keycloak.adminUser')!,
      password: this.config.get<string>('keycloak.adminPassword')!,
      grantType: 'password',
      clientId: this.config.get<string>('keycloak.adminClientId')!,
    });
    // 15 s of margin so a call that starts just before expiry is not rejected.
    const exp = KeycloakAdminService.tokenExpiryMs(this.client.accessToken);
    this.adminClientValidUntil = exp ? exp - 15_000 : 0;
    this.adminClientIssuedAt = Date.now();
  }

  /** `exp` of a JWT in epoch ms, or 0 when it cannot be read. */
  private static tokenExpiryMs(token?: string): number {
    try {
      const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
      return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
    } catch {
      return 0;
    }
  }

  /** When the admin client's current access token stops being safe to use (epoch ms). */
  private adminClientValidUntil = 0;
  private adminClientAuthInflight: Promise<void> | null = null;

  /**
   * Every admin call used to begin with a full password sign-in to the master realm, which costs
   * Keycloak a second or more under load; project creation made several in a row. The token is
   * reused until shortly before it expires and concurrent callers share one sign-in.
   */
  private async ensureAuth() {
    if (Date.now() < this.adminClientValidUntil) return;
    if (this.adminClientAuthInflight) {
      try {
        await this.adminClientAuthInflight;
        return;
      } catch {
        // fall through and try on our own
      }
    }
    try {
      this.adminClientAuthInflight = this.withRetry('ensureAuth', () => this.authenticate()).finally(() => {
        this.adminClientAuthInflight = null;
      });
      await this.adminClientAuthInflight;
    } catch (err: any) {
      if (isKeycloakUnavailable(err)) throw err;
      this.logger.error('Failed to re-authenticate with Keycloak', err);
      throw new InternalServerErrorException(
        `Keycloak authentication failed: ${err.message || 'unknown error'}`,
      );
    }
  }

  private async resolvePlatformUserId(
    userId: string,
    email?: string,
  ): Promise<string> {
    const byId = await this.client.users.findOne({ realm: 'master', id: userId });
    if (byId?.id) return byId.id;
    if (email) {
      const byEmail = await this.findPlatformUserByEmail(email);
      if (byEmail?.id) return byEmail.id;
    }
    throw new InternalServerErrorException(coded('KEYCLOAK_ACCOUNT_NOT_FOUND', 'Platform user not found in Keycloak'));
  }

  /**
   * Quick connectivity check — authenticates and lists realms.
   * Throws with a descriptive message if Keycloak is unreachable or credentials are wrong.
   */
  async assertHealthy(): Promise<void> {
    try {
      // 4 attempts (1s, 2s, 4s backoff) ride out short Keycloak latency spikes.
      await this.withRetry(
        'healthCheck',
        async () => {
          if (Date.now() >= this.adminClientValidUntil) await this.authenticate();
          // One realm, not the list: GET /admin/realms walks every project realm and, with
          // ~150 of them, does not answer within 30 s. That made every project create fail its
          // health check after ~10 s even though Keycloak was up.
          try {
            await this.client.realms.findOne({ realm: 'master' });
          } catch (err) {
            // A rejected token (Keycloak restarted, keys rotated) must trigger a fresh sign-in on retry.
            this.adminClientValidUntil = 0;
            throw err;
          }
        },
        4,
        1000,
      );
    } catch (err: any) {
      const url = this.config.get<string>('keycloak.url');
      this.logger.error(`Keycloak health check failed at ${url}: ${err.message || 'unknown error'}`);
      throw new ServiceUnavailableException(
        coded('AUTH_TEMPORARILY_UNAVAILABLE', 'The authentication service is temporarily unavailable. Please try again in a few seconds.'),
      );
    }
  }

  // ── Realm operations ──

  /**
   * `newProject` is set only by project creation (#439, #445, #419): the realm then also starts
   * with single-use refresh tokens (rotation with reuse detection) and the 8-character minimum
   * new projects' auth config has. A realm rebuilt for an existing project (reactivation, repair,
   * reprovision) keeps the older defaults, so an app built against it behaves as before.
   *
   * `deferSetup` skips the best-effort steps of finishRealmSetup so the caller can run them
   * beside createClients instead of one after another.
   */
  async createRealm(
    realmName: string,
    opts: {
      newProject?: boolean;
      deferSetup?: boolean;
      /**
       * Keycloak's own sign-up page (SEC-1218-7): the project's allowSignup. Defaults to true,
       * the default of allowSignup, so a new project's realm is what it always was.
       */
      registrationAllowed?: boolean;
    } = {},
  ): Promise<void> {
    await this.ensureAuth();
    // If a disabled (archived) realm with this name exists, remove it first
    // so we can create a fresh one without conflict.
    const state = await this.getRealmState(realmName);
    // A leftover of an unfinished creation has no users. A realm in use is never replaced from here.
    if (state === 'enabled' && Number(await this.client.users.count({ realm: realmName })) > 0) {
      throw new ConflictException(coded('AUTH_REALM_IN_USE', `The authentication realm "${realmName}" is in use and was not replaced.`, { realm: realmName }));
    }
    if (state !== 'missing') {
      this.logger.warn(`Realm "${realmName}" already exists, deleting before recreate`);
      await withLongKeycloakTimeout(() => this.client.realms.del({ realm: realmName }));
      // Re-authenticate after delete to ensure a fresh token for the create call
      await this.ensureAuth();
      // Wait briefly for Keycloak to fully clean up internal state (caches, JPA flush)
      await new Promise((r) => setTimeout(r, 2000));
    }
    // Creating a realm takes Keycloak seconds to tens of seconds: the long admin timeout.
    await this.withRetry(`createRealm(${realmName})`, () =>
      withLongKeycloakTimeout(() => this.client.realms.create({
        realm: realmName,
        enabled: true,
        registrationAllowed: opts.registrationAllowed !== false,
        loginWithEmailAllowed: true,
        duplicateEmailsAllowed: false,
        verifyEmail: false,
        accessTokenLifespan: 1800,
        ssoSessionIdleTimeout: 2592000,  // 30 days
        ssoSessionMaxLifespan: 2592000,  // 30 days
        offlineSessionIdleTimeout: 2592000, // 30 days
        // The same minimum as the project's auth config and a temporary lockout
        // after repeated failures (#17). Existing realms keep their settings; all
        // of it is editable under Auth > Policies.
        ...newRealmPolicyDefaults(opts.newProject === true),
        bruteForceProtected: true,
        permanentLockout: false,
        failureFactor: 10,
        waitIncrementSeconds: 60,
        maxFailureWaitSeconds: 900,
        ...(realmSmtpServer(this.config) ? { smtpServer: realmSmtpServer(this.config)! } : {}),
      })),
    );

    if (!opts.deferSetup) await this.finishRealmSetup(realmName);

    this.logger.log(`Realm "${realmName}" created`);
  }

  /**
   * SEC-1218-7: Keycloak's own registration page follows the project's allowSignup, so a project
   * that turned sign-up off cannot be joined through the realm's hosted page either. Reads first
   * and writes only `registrationAllowed` when it differs; true when it wrote.
   */
  async setRealmRegistrationAllowed(realmName: string, allowed: boolean): Promise<boolean> {
    await this.ensureAuth();
    const realm = await this.client.realms.findOne({ realm: realmName });
    if (!realm) throw new NotFoundException(coded('AUTH_REALM_NOT_FOUND', `Realm "${realmName}" not found`, { realm: realmName }));
    if (realm.registrationAllowed === allowed) return false;
    await this.client.realms.update({ realm: realmName }, { registrationAllowed: allowed });
    this.logger.log(`Realm "${realmName}": registrationAllowed=${allowed}`);
    return true;
  }

  /**
   * Best-effort settings applied after a realm exists: no default VERIFY_EMAIL action and the
   * social sign-in profile. Never throws. Independent of the clients, so project creation runs
   * it in parallel with createClients.
   */
  async finishRealmSetup(realmName: string): Promise<void> {
    try {
      const baseUrl = this.config.get<string>('keycloak.url');
      const adminToken = await this.getAdminAccessToken();
      const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
      const { data: actions } = await axios.get(
        `${baseUrl}/admin/realms/${realmName}/authentication/required-actions`,
        { headers },
      );
      for (const action of actions) {
        if (action.alias === 'VERIFY_EMAIL' && action.defaultAction) {
          await axios.put(
            `${baseUrl}/admin/realms/${realmName}/authentication/required-actions/${action.alias}`,
            { ...action, defaultAction: false },
            { headers },
          );
        }
      }
    } catch (err: any) {
      this.logger.warn(`Could not disable VERIFY_EMAIL default action: ${err.message}`);
    }

    // Social sign-in never stops on a Keycloak profile page (names optional, VERIFY_PROFILE off).
    const socialProblems = await this.ensureSocialLoginProfile(realmName).catch((err: any) => [String(err?.message ?? err)]);
    if (socialProblems.length) {
      this.logger.warn(`Social sign-in setup for "${realmName}" reported: ${socialProblems.join('; ')}`);
    }
  }

  /**
   * Register the OAuth callback on a project's anon client.
   *
   * The anon client is created with the standard flow enabled but no redirect
   * URIs, and Keycloak refuses an authorization request whose redirect_uri
   * matches nothing — so every social sign-in failed with "Invalid parameter:
   * redirect_uri" on every project that configured one. Email and password
   * sign-in kept working, because that uses the direct grant and never
   * redirects, which is why the gap went unnoticed.
   *
   * The project id is not known when the client is created — the row does not
   * exist yet — so the URI is written here instead, at the one moment both the
   * realm and the project are known: just before an authorization request is
   * handed out. Idempotent, so it costs one read on every sign-in after the
   * first and repairs a client that predates the fix.
   *
   * Only the exact callback for this project is added, with the wildcard
   * confined to the provider segment. A broader pattern on a redirect URI is
   * an open redirect, which is the hole this kind of setting usually opens.
   */
  async ensureAnonClientRedirectUri(
    realmName: string,
    callbackUri: string,
    clientId: string = `${realmName}-anon`,
  ): Promise<void> {
    await this.ensureAuth();
    const anonClientId = clientId;

    const found = await this.withRetry(`findClient(${anonClientId})`, () =>
      this.client.clients.find({ realm: realmName, clientId: anonClientId }),
    );
    const existing = found?.[0];
    if (!existing?.id) {
      this.logger.warn(
        `Cannot register the OAuth callback: client "${anonClientId}" does not exist in realm "${realmName}"`,
      );
      return;
    }

    const current = existing.redirectUris ?? [];
    if (current.includes(callbackUri)) return;

    await this.withRetry(`updateClientRedirectUris(${anonClientId})`, () =>
      this.client.clients.update(
        { realm: realmName, id: existing.id! },
        { ...existing, redirectUris: [...current, callbackUri] },
      ),
    );
    this.logger.log(`Registered OAuth callback on "${anonClientId}": ${callbackUri}`);
  }

  /**
   * Register the one URI Keycloak may send a browser to after a sign-out
   * (`post.logout.redirect.uris`, `##`-separated). Only this API's own
   * logout callback for the project is added: it checks the app URL against the
   * project's redirect allowlist itself, so the realm never needs the app URLs.
   * Idempotent; existing entries are kept.
   */
  async ensureAnonClientPostLogoutRedirectUri(
    realmName: string,
    uri: string,
    clientId: string = `${realmName}-anon`,
  ): Promise<void> {
    await this.ensureAuth();
    const found = await this.withRetry(`findClient(${clientId})`, () =>
      this.client.clients.find({ realm: realmName, clientId }),
    );
    const existing = found?.[0];
    if (!existing?.id) {
      this.logger.warn(`Cannot register the logout callback: client "${clientId}" does not exist in realm "${realmName}"`);
      return;
    }
    const attributes = { ...((existing.attributes as Record<string, string> | undefined) ?? {}) };
    const current = String(attributes['post.logout.redirect.uris'] ?? '')
      .split('##')
      .map((s) => s.trim())
      .filter(Boolean);
    if (current.includes(uri)) return;
    attributes['post.logout.redirect.uris'] = [...current, uri].join('##');
    await this.withRetry(`updateClientPostLogoutUris(${clientId})`, () =>
      this.client.clients.update({ realm: realmName, id: existing.id! }, { ...existing, attributes }),
    );
    this.logger.log(`Registered logout callback on "${clientId}": ${uri}`);
  }

  async createClients(realmName: string): Promise<ProjectClients> {
    await this.ensureAuth();

    const anonClientId = `${realmName}-anon`;
    const serviceClientId = `${realmName}-service`;

    // The three clients are independent: create them together, not one after another.
    const anon = this.withRetry(`createClient(${anonClientId})`, () =>
      this.client.clients.create({
        realm: realmName,
        clientId: anonClientId,
        enabled: true,
        publicClient: true,
        directAccessGrantsEnabled: true,
        standardFlowEnabled: true,
        protocolMappers: [AUTH_TIME_MAPPER, ...goTrueClientMappers('aal1')],
      }),
    );

    // A session that passed a second factor is minted through this twin of the
    // anon client; the only difference is what its tokens say about `aal`.
    const aal2 = this.createAal2Client(realmName);

    const serviceSecret = uuid();
    const service = this.withRetry(`createClient(${serviceClientId})`, () =>
      this.client.clients.create({
        realm: realmName,
        clientId: serviceClientId,
        enabled: true,
        publicClient: false,
        serviceAccountsEnabled: true,
        directAccessGrantsEnabled: true,
        secret: serviceSecret,
      }),
    );
    // allSettled so no rejection is left unhandled when one fails; the first failure is thrown.
    const settled = await Promise.allSettled([anon, aal2, service]);
    const failed = settled.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (failed) throw failed.reason;

    this.logger.log(`Clients created for realm "${realmName}"`);

    const anonKey = `bf_anon_${randomBytes(32).toString('base64url')}`;
    const serviceKey = `bf_service_${randomBytes(32).toString('base64url')}`;
    return { anonKey, serviceKey };
  }

  /**
   * SEC-1218-22: the aal2 client is created hardened (no password grant, the `bf_mint` marker
   * mapper) unless AAL2_CLIENT_HARDENING=off. Its sessions are only ever minted (impersonation
   * plus a code exchange, which needs the standard flow), never signed in with a password.
   */
  private async createAal2Client(realmName: string): Promise<void> {
    const clientId = realmPublicClientId(realmName, 'aal2');
    const hardened = this.aal2Hardening() !== 'off';
    await this.withRetry(`createClient(${clientId})`, () =>
      this.client.clients.create({
        realm: realmName,
        clientId,
        enabled: true,
        publicClient: true,
        directAccessGrantsEnabled: !hardened,
        standardFlowEnabled: true,
        protocolMappers: [AUTH_TIME_MAPPER, ...goTrueClientMappers('aal2'), ...(hardened ? [AAL2_MINT_MAPPER] : [])],
      }),
    );
    if (hardened) this.aal2Hardened.add(realmName);
  }

  private aal2Hardening() {
    return aal2HardeningMode(this.config.get<string>(AAL2_CLIENT_HARDENING_ENV));
  }

  /** Realms whose aal2 client is known to be hardened in this process. */
  private readonly aal2Hardened = new Set<string>();

  /**
   * SEC-1218-22, for a realm that exists: `<realm>-anon-aal2` stops taking the password grant
   * and gets the `bf_mint` mapper, so only a session the API minted carries the marker the
   * API-key guard requires before it believes `aal2`. The standard flow stays on: minting needs
   * it (an authorization request with the impersonation cookie, then a code exchange), and an
   * interactive sign-in through it yields a token without the marker, which the guard reads as
   * aal1. Idempotent and cached per process; a realm without the client is left alone (it gets a
   * hardened one when it is created). AAL2_CLIENT_HARDENING=off makes it a no-op.
   *
   * Runs from the ensure paths (every aal2 mint and refresh, through
   * ensureRealmClientGoTrueMappers) and the repair route (ensureRealmGoTrueCompat); never as a
   * sweep over all realms. Returns whether the client is hardened now.
   */
  async hardenAal2Client(realmName: string): Promise<boolean> {
    if (this.aal2Hardening() === 'off') return false;
    if (this.aal2Hardened.has(realmName)) return true;
    await this.ensureAuth();
    const clientId = realmPublicClientId(realmName, 'aal2');
    const [c] = await this.client.clients.find({ realm: realmName, clientId });
    if (!c?.id) return false;
    // The mapper first: a token minted between the two steps must already carry the marker.
    const present = new Set(
      (await this.client.clients.listProtocolMappers({ realm: realmName, id: c.id })).map((m) => m.name),
    );
    if (!present.has(AAL2_MINT_MAPPER.name)) {
      await this.client.clients.addProtocolMapper({ realm: realmName, id: c.id }, AAL2_MINT_MAPPER);
      this.logger.log(`Added ${AAL2_MINT_MAPPER.name} mapper to "${clientId}" in realm "${realmName}"`);
    }
    if (c.directAccessGrantsEnabled !== false) {
      await this.client.clients.update({ realm: realmName, id: c.id }, { directAccessGrantsEnabled: false });
      this.logger.log(`Disabled direct access grants on "${clientId}" in realm "${realmName}" (SEC-1218-22)`);
    }
    this.aal2Hardened.add(realmName);
    return true;
  }

  /** Realms whose public clients are known to carry the GoTrue claim mappers in this process. */
  private readonly goTrueMapped = new Set<string>();

  /**
   * Make a public client of the realm produce GoTrue-shaped tokens. Realms created before the
   * mappers were part of createClients get them on their first sign-in through the facade; a
   * missing aal2 client is created outright. Idempotent and cached per process.
   */
  async ensureRealmClientGoTrueMappers(realmName: string, clientId: string): Promise<void> {
    const key = `${realmName}/${clientId}`;
    if (this.goTrueMapped.has(key)) return;
    await this.ensureAuth();
    const aal: AssuranceLevel = clientId === realmPublicClientId(realmName, 'aal2') ? 'aal2' : 'aal1';
    let [c] = await this.client.clients.find({ realm: realmName, clientId });
    if (!c?.id && aal === 'aal2') {
      await this.createAal2Client(realmName);
      [c] = await this.client.clients.find({ realm: realmName, clientId });
    }
    if (!c?.id) {
      throw new BadRequestException(coded('AUTH_REALM_CLIENT_MISSING', `Client "${clientId}" does not exist in realm "${realmName}"`, { client: clientId, realm: realmName }));
    }
    const present = new Set(
      (await this.client.clients.listProtocolMappers({ realm: realmName, id: c.id })).map((m) => m.name),
    );
    for (const mapper of goTrueClientMappers(aal)) {
      if (present.has(mapper.name)) continue;
      await this.client.clients.addProtocolMapper({ realm: realmName, id: c.id }, mapper);
      this.logger.log(`Added ${mapper.name} mapper to "${clientId}" in realm "${realmName}"`);
    }
    // SEC-1218-22: the aal2 client of a realm that predates the fix is hardened on its first
    // mint or refresh here. Best-effort: a failure costs the hardening of this call, never the
    // mint (the guard still reads an unmarked aal2 token as aal1).
    if (aal === 'aal2') {
      await this.hardenAal2Client(realmName).catch((err: any) =>
        this.logger.warn(`aal2 client of "${realmName}" not hardened: ${err?.message ?? err}`),
      );
    }
    this.goTrueMapped.add(key);
  }

  /**
   * Everything the GoTrue facade needs from a realm, for the repair routes: both public
   * clients with their mappers, and custom attributes writable. Each step is best-effort
   * and reported, so one failure does not hide the others.
   */
  async ensureRealmGoTrueCompat(realmName: string): Promise<string[]> {
    const problems: string[] = [];
    for (const aal of ['aal1', 'aal2'] as AssuranceLevel[]) {
      const clientId = realmPublicClientId(realmName, aal);
      try {
        this.goTrueMapped.delete(`${realmName}/${clientId}`);
        await this.ensureRealmClientGoTrueMappers(realmName, clientId);
      } catch (err: any) {
        problems.push(`${clientId}: ${err?.message ?? err}`);
      }
    }
    if (this.aal2Hardening() !== 'off') {
      this.aal2Hardened.delete(realmName);
      try {
        await this.hardenAal2Client(realmName);
      } catch (err: any) {
        problems.push(`${realmPublicClientId(realmName, 'aal2')} hardening: ${err?.message ?? err}`);
      }
    }
    await this.ensureUnmanagedAttributes(realmName);
    return problems;
  }

  /**
   * ProjectAuthConfig.tokenExpirySeconds, applied to the realm.
   *
   * 0 means "signed in until sign-out": the session (which bounds the refresh token) is
   * made as long as Keycloak allows, and the access token keeps an hour, renewed in the
   * background by the SDK. An access token that never expires could not be taken back
   * once issued, so the long part is the session, which sign-out and revoke do end.
   * A number sets the access token lifetime; the session is kept at least that long.
   */
  async setRealmAccessTokenLifespan(realmName: string, seconds: number): Promise<void> {
    await this.ensureAuth();
    const THIRTY_DAYS = 30 * 24 * 60 * 60;
    const UNTIL_SIGN_OUT = 2_000_000_000; // ~63 years, inside Keycloak's 32-bit seconds
    const s = Math.floor(Number(seconds) || 0);
    const updates =
      s <= 0
        ? {
            accessTokenLifespan: 3600,
            ssoSessionIdleTimeout: UNTIL_SIGN_OUT,
            ssoSessionMaxLifespan: UNTIL_SIGN_OUT,
            offlineSessionIdleTimeout: UNTIL_SIGN_OUT,
          }
        : (() => {
            const lifespan = Math.max(60, Math.min(s, UNTIL_SIGN_OUT));
            const session = Math.max(THIRTY_DAYS, lifespan);
            return {
              accessTokenLifespan: lifespan,
              ssoSessionIdleTimeout: session,
              ssoSessionMaxLifespan: session,
              offlineSessionIdleTimeout: session,
            };
          })();
    await this.client.realms.update({ realm: realmName }, updates);
    this.logger.log(
      `Realm "${realmName}" sessions ${s <= 0 ? 'last until sign-out' : `last ${updates.ssoSessionMaxLifespan}s`}, access tokens ${updates.accessTokenLifespan}s`,
    );
  }

  /**
   * Deleting a realm takes Keycloak long, and callers use it to roll back a half-made project:
   * the long admin timeout, and it runs even while that realm's circuit is open (an open circuit
   * must not leave an orphaned realm behind). It still fails when Keycloak does not answer.
   */
  async deleteRealm(realmName: string): Promise<void> {
    await this.ensureAuth();
    // Only the delete itself may pass an open circuit (it also undoes a half-created realm).
    await withLongKeycloakTimeout(() => this.client.realms.del({ realm: realmName }), { ignoreOpenCircuit: true });
    this.logger.log(`Realm "${realmName}" deleted`);
  }

  async disableRealm(realmName: string): Promise<void> {
    await this.ensureAuth();
    await this.client.realms.update({ realm: realmName }, { enabled: false });
    this.logger.log(`Realm "${realmName}" disabled`);
  }

  async enableRealm(realmName: string): Promise<void> {
    await this.ensureAuth();
    await this.client.realms.update({ realm: realmName }, { enabled: true });
    this.logger.log(`Realm "${realmName}" enabled`);
  }

  /**
   * Tells "the realm is gone" apart from "Keycloak could not be asked", which a
   * decision that creates (and so replaces) a realm depends on. This throws on
   * any failure other than a clean not-found.
   */
  async getRealmState(realmName: string): Promise<'enabled' | 'disabled' | 'missing'> {
    await this.ensureAuth();
    try {
      const realm = await this.client.realms.findOne({ realm: realmName });
      if (!realm) return 'missing';
      return realm.enabled ? 'enabled' : 'disabled';
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      if (status === 404) return 'missing';
      throw err;
    }
  }

  /** False only for a clean not-found; any other failure is thrown, as in getRealmState(). */
  async realmExists(realmName: string): Promise<boolean> {
    return (await this.getRealmState(realmName)) !== 'missing';
  }

  async getRealmInfo(realmName: string) {
    await this.ensureAuth();
    const realm = await this.client.realms.findOne({ realm: realmName });
    if (!realm) {
      this.logger.error(`Realm "${realmName}" not found in Keycloak`);
      throw new InternalServerErrorException(
        coded('AUTH_REALM_MISSING', `Authentication realm "${realmName}" not found. The realm may need to be re-provisioned.`, { realm: realmName }),
      );
    }
    const users = await this.client.users.count({ realm: realmName });
    const clients = await this.client.clients.find({ realm: realmName });

    return {
      name: realm?.realm,
      enabled: realm?.enabled,
      userCount: users,
      clientCount: clients.length,
      registrationAllowed: realm?.registrationAllowed,
      loginWithEmailAllowed: realm?.loginWithEmailAllowed,
    };
  }

  // ── Realm user operations ──

  /**
   * Every user of a realm, page by page. For exports and backups: a single `listUsers`
   * call answers one page, and the sign-in server's default page is 100.
   */
  async listAllUsers(realmName: string, opts: { withMetadata?: boolean } = {}) {
    const PAGE = 500;
    const all: Awaited<ReturnType<KeycloakAdminService['listUsers']>> = [];
    for (let first = 0; ; first += PAGE) {
      const page = await this.listUsers(realmName, { first, max: PAGE, ...opts });
      all.push(...page);
      if (page.length < PAGE) return all;
    }
  }

  /**
   * A page of a realm's users. `search` matches username, e-mail, first and last name
   * (Keycloak's own search, over every user of the realm). Keycloak answers 100 users when
   * no `max` is sent, so a realm with more had the rest unreachable; the page is explicit now.
   */
  async listUsers(
    realmName: string,
    /** `withMetadata` adds `app_metadata` and `user_metadata` (backups; the dashboard's list does without). */
    opts: { search?: string; email?: string; first?: number; max?: number; withMetadata?: boolean } = {},
  ) {
    await this.ensureAuth();
    const search = opts.search?.trim();
    // `email` is an exact, case-insensitive match; `search` stays a partial one.
    const email = opts.email?.trim().toLowerCase();
    const found = await this.client.users.find({
      realm: realmName,
      briefRepresentation: false,
      first: Math.max(0, Math.floor(opts.first ?? 0)),
      max: Math.min(500, Math.max(1, Math.floor(opts.max ?? 100))),
      ...(email ? { email, exact: true } : search ? { search } : {}),
    });
    const users = email ? found.filter((u) => (u.email ?? '').toLowerCase() === email) : found;
    return users.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      enabled: u.enabled,
      emailVerified: u.emailVerified,
      phoneNumber: (u.attributes as any)?.phoneNumber?.[0] ?? null,
      phoneVerified: (u.attributes as any)?.phoneVerified?.[0] === 'true',
      isAnonymous: this.isAnonymousUser(u),
      createdTimestamp: u.createdTimestamp,
      ...(opts.withMetadata
        ? {
            app_metadata: { ...DEFAULT_APP_METADATA, ...KeycloakAdminService.readJsonAttribute(u, 'app_metadata') },
            user_metadata: KeycloakAdminService.readJsonAttribute(u, 'user_metadata'),
            // The end of a timed ban, so a restored user is let in again when it is over.
            ...((u.attributes as any)?.banned_until?.[0] ? { bannedUntil: (u.attributes as any).banned_until[0] } : {}),
          }
        : {}),
    }));
  }

  // ── Sessions / providers / lifecycle emails (auth dashboard) ──

  /** Active sessions for a single realm user. */
  async listUserSessions(realmName: string, userId: string) {
    await this.ensureAuth();
    const sessions = await this.client.users.listSessions({ realm: realmName, id: userId });
    const mapped = (sessions || []).map((s: any) => ({
      id: s.id,
      ipAddress: s.ipAddress ?? null,
      start: s.start ?? null,
      lastAccess: s.lastAccess ?? null,
      clients: s.clients ? Object.values(s.clients) : [],
      location: null as string | null,
    }));
    return this.enrichGeo(mapped);
  }

  /** Revoke one specific session (Keycloak has no admin-client wrapper for this). */
  async revokeUserSession(realmName: string, sessionId: string) {
    await this.ensureAuth();
    const baseUrl = this.config.get<string>('keycloak.url');
    const adminToken = await this.getAdminAccessToken();
    await axios.delete(`${baseUrl}/admin/realms/${realmName}/sessions/${sessionId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    return { message: 'Session revoked' };
  }

  /** Sign the user out of all sessions. */
  async logoutAllUserSessions(realmName: string, userId: string) {
    await this.ensureAuth();
    await this.client.users.logout({ realm: realmName, id: userId });
    return { message: 'All sessions signed out' };
  }

  /**
   * End a dashboard account's sessions (master realm): every online session, or every one but
   * `keepSessionId` (the session that asked), and always every offline session. `basefyio login`
   * holds an offline session of its own that no dashboard sign-out reaches, and Keycloak's
   * `users.logout` ends online sessions only, so offline ones are listed per client and deleted.
   *
   * An offline session whose id is the kept session's was created from that same browser session
   * (CLI authorised with prompt=none); Keycloak ends the two together, so then nothing is kept and
   * `keptCurrent` is false. When nothing is kept, `users.logout` also sets the user's not-before,
   * so tokens issued earlier are refused on refresh. A session that is already gone is skipped.
   *
   * Every session ended here, also on a partial failure, is recorded in Redis so the API refuses
   * its access tokens at once (JwtStrategy). Failing to record is logged and changes nothing else.
   *
   * `ended`: the ids of the sessions this call ended, online and offline.
   */
  async endPlatformUserSessions(
    userId: string,
    opts: { email?: string; keepSessionId?: string } = {},
  ): Promise<{ keptCurrent: boolean; ended: string[] }> {
    await this.ensureAuth();
    const realm = 'master';
    const id = await this.resolvePlatformUserId(userId, opts.email);
    // The API signs in to this realm as `keycloak.adminUser`: ending that account's sessions
    // would make every pod's admin token stale. It is no dashboard account; refuse.
    const adminUser = String(this.config.get<string>('keycloak.adminUser') || '').trim().toLowerCase();
    const account = await this.client.users.findOne({ realm, id });
    const names = [account?.username, account?.email].map((v) => String(v || '').trim().toLowerCase());
    if (adminUser && names.includes(adminUser)) {
      throw new InternalServerErrorException("Refusing to end the sessions of the API's own Keycloak account");
    }
    const { ids: offlineIds, lifespans } = await this.listPlatformOfflineSessions(id);
    const keep =
      opts.keepSessionId && !offlineIds.includes(opts.keepSessionId) ? opts.keepSessionId : undefined;
    // Listed before anything ends: the ids of what is ended are recorded below.
    const online = ((await this.client.users.listSessions({ realm, id })) ?? [])
      .map((s) => s?.id)
      .filter((sid): sid is string => !!sid);
    const ended: string[] = [];
    let endedAll = false;

    try {
      if (keep) {
        for (const sid of online) {
          if (sid === keep) continue;
          await this.client.realms.deleteSession({ realm, session: sid, isOffline: false }, { catchNotFound: true });
          ended.push(sid);
        }
      } else {
        await this.client.users.logout({ realm, id });
        ended.push(...online);
        endedAll = true;
      }
      for (const sessionId of offlineIds) {
        await this.client.realms.deleteSession({ realm, session: sessionId, isOffline: true }, { catchNotFound: true });
        ended.push(sessionId);
      }
    } finally {
      await this.recordEndedPlatformSessions(id, ended, endedAll, lifespans);
    }
    return { keptCurrent: !!keep, ended: [...new Set(ended)] };
  }

  /**
   * Ends one phone's session: an offline session of a dashboard account (master realm) whose id no browser shares
   * (separatePlatformOfflineSession). Its access tokens are refused at once (JwtStrategy), also when Keycloak had
   * ended the session before: that is recorded first. False: Keycloak had no such session of this user any more.
   *
   * When the ending fails, Keycloak is asked again: a session that is gone after all counts as ended. Otherwise it is
   * an error, and the access tokens are accepted again only when Keycloak answered the request and still lists the
   * session. After a timeout, or when it cannot be asked, it may end the session yet: they stay refused.
   *
   * Never call it with an id a browser uses: Keycloak ends the online session with the same id as well.
   */
  async endPlatformOfflineSession(keycloakUserId: string, sessionId: string): Promise<boolean> {
    await this.ensureAuth();
    const realm = 'master';
    const account = await this.client.users.findOne({ realm, id: keycloakUserId });
    const { ids, lifespans } = account ? await this.listPlatformOfflineSessions(keycloakUserId) : { ids: [], lifespans: [] };
    const found = ids.includes(sessionId);
    const acceptAgain = this.redis
      ? await refusePlatformSession(this.redis.durable(), sessionId, await this.platformRevocationTtl(lifespans))
      : async () => undefined;
    if (!found) return false;
    try {
      await this.client.realms.deleteSession({ realm, session: sessionId, isOffline: true }, { catchNotFound: true });
    } catch (err) {
      const lives = await this.listPlatformOfflineSessions(keycloakUserId).then(
        (now) => now.ids.includes(sessionId),
        () => undefined,
      );
      if (lives === false) return true;
      const answered = classifyKeycloakError(err) === 'success';
      const accepted = lives && answered && (await acceptAgain().then(() => true, () => false));
      if (!accepted) {
        this.logger.error(`A session of platform user ${keycloakUserId} may not have ended; its access tokens stay refused`);
      }
      throw err;
    }
    return true;
  }

  /**
   * Makes a new offline session stand alone. Every grant with offline_access also makes an online session with the
   * same id, which a later browser sign-in could join; it is ended and the offline one lives on.
   *
   * With `notBefore` (epoch ms): false, and nothing is ended, when the online session is older than that. The
   * offline session was then made from a browser that was already signed in, and ending it would sign that browser out.
   */
  async separatePlatformOfflineSession(keycloakUserId: string, sessionId: string, notBefore?: number): Promise<boolean> {
    await this.ensureAuth();
    const realm = 'master';
    const online = (await this.client.users.listSessions({ realm, id: keycloakUserId })) ?? [];
    const twin = online.find((s) => s?.id === sessionId);
    if (!twin) return true;
    if (notBefore !== undefined && Number(twin.start ?? 0) < notBefore) return false;
    await this.client.realms.deleteSession({ realm, session: sessionId, isOffline: false }, { catchNotFound: true });
    return true;
  }

  /** Never throws: the sessions are ended whether or not this record is written. */
  private async recordEndedPlatformSessions(
    keycloakUserId: string,
    sids: string[],
    allOfUser: boolean,
    clientLifespans: number[],
  ): Promise<void> {
    try {
      await this.writeEndedPlatformSessions(keycloakUserId, sids, allOfUser, clientLifespans);
    } catch (err: any) {
      this.logger.error(
        `Could not record the ended sessions of platform user ${keycloakUserId}; their access tokens stay valid until they expire (${err?.name ?? 'error'})`,
      );
    }
  }

  private async writeEndedPlatformSessions(
    keycloakUserId: string,
    sids: string[],
    allOfUser: boolean,
    clientLifespans: number[],
  ): Promise<void> {
    if (!this.redis || (!sids.length && !allOfUser)) return;
    const ttl = await this.platformRevocationTtl(clientLifespans);
    await recordEndedPlatformSessions(
      this.redis.durable(),
      sids,
      ttl,
      allOfUser ? { sub: keycloakUserId, nowSeconds: Math.floor(Date.now() / 1000) } : undefined,
    );
  }

  private async platformRevocationTtl(clientLifespans: number[]): Promise<number> {
    let realmLifespan: number | undefined;
    try {
      realmLifespan = (await this.client.realms.findOne({ realm: 'master' }))?.accessTokenLifespan;
    } catch {
      realmLifespan = undefined; // the fallback TTL applies
    }
    return realmLifespan ? platformRevocationTtlSeconds([realmLifespan, ...clientLifespans]) : platformRevocationTtlSeconds([]);
  }

  /**
   * Ids of the user's offline sessions in the master realm: those of the two clients the CLI
   * asks for offline tokens (platform client, sign-in client) and of any other client the user
   * holds an offline token or consent for. Also each client's own access-token lifespan, if set.
   */
  private async listPlatformOfflineSessions(keycloakUserId: string): Promise<{ ids: string[]; lifespans: number[] }> {
    const realm = 'master';
    const clientIds = new Set<string>([
      this.getPlatformOAuthClientId(),
      this.config.get<string>('keycloak.adminClientId') || 'admin-cli',
    ]);
    const consents = await this.client.users.listConsents({ realm, id: keycloakUserId });
    for (const c of consents ?? []) {
      if (c?.clientId) clientIds.add(c.clientId);
    }
    const ids = new Set<string>();
    const lifespans: number[] = [];
    for (const clientId of clientIds) {
      const [client] = await this.client.clients.find({ realm, clientId });
      if (!client?.id) continue;
      const own = Number(client.attributes?.['access.token.lifespan']);
      if (Number.isFinite(own) && own > 0) lifespans.push(own);
      const sessions = await this.client.users.listOfflineSessions({ realm, id: keycloakUserId, clientId: client.id });
      for (const s of sessions ?? []) {
        if (s?.id) ids.add(s.id);
      }
    }
    return { ids: [...ids], lifespans };
  }

  /** OAuth/identity providers the user has linked (e.g. google, github). */
  async listUserFederatedIdentities(realmName: string, userId: string): Promise<string[]> {
    await this.ensureAuth();
    const fis = await this.client.users.listFederatedIdentities({ realm: realmName, id: userId });
    return (fis || []).map((f: any) => f.identityProvider).filter(Boolean);
  }

  /** The user's linked identities with the username the provider gave (Google: the address). */
  async listUserFederatedIdentityLinks(
    realmName: string,
    userId: string,
  ): Promise<Array<{ identityProvider: string; userName?: string }>> {
    await this.ensureAuth();
    const fis = await this.client.users.listFederatedIdentities({ realm: realmName, id: userId });
    return (fis || [])
      .filter((f: any) => typeof f?.identityProvider === 'string' && f.identityProvider)
      .map((f: any) => ({
        identityProvider: f.identityProvider as string,
        userName: typeof f.userName === 'string' ? f.userName : undefined,
      }));
  }

  /** Remove the user's link to one identity provider (the account itself stays). */
  async removeUserFederatedIdentity(realmName: string, userId: string, provider: string): Promise<void> {
    await this.ensureAuth();
    await this.client.users.delFromFederatedIdentity({ realm: realmName, id: userId, federatedIdentityId: provider });
    this.logger.log(`Removed the ${provider} link of user ${userId} in realm "${realmName}"`);
  }

  /** Send a lifecycle email (UPDATE_PASSWORD = recovery, VERIFY_EMAIL = confirm). */
  async sendUserActionsEmail(realmName: string, userId: string, actions: string[]) {
    await this.ensureAuth();
    await this.client.users.executeActionsEmail({
      realm: realmName,
      id: userId,
      actions: actions as any,
      lifespan: 12 * 60 * 60,
    });
    return { message: 'Email sent' };
  }

  /** Add/remove a required action (e.g. CONFIGURE_TOTP to force MFA enrollment). */
  async setUserRequiredAction(realmName: string, userId: string, action: string, enabled: boolean) {
    await this.ensureAuth();
    const u = await this.client.users.findOne({ realm: realmName, id: userId });
    const current = new Set<string>((u?.requiredActions as string[]) || []);
    if (enabled) current.add(action);
    else current.delete(action);
    await this.client.users.update(
      { realm: realmName, id: userId },
      { requiredActions: Array.from(current) as any },
    );
    return { message: enabled ? 'Required action added' : 'Required action removed' };
  }

  private geoCache = new Map<string, string>();

  private isPrivateIp(ip: string): boolean {
    return (
      !ip ||
      ip === '127.0.0.1' ||
      ip === '::1' ||
      /^10\./.test(ip) ||
      /^192\.168\./.test(ip) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
      ip.startsWith('fc') ||
      ip.startsWith('fd')
    );
  }

  /** Best-effort IP → "City, Country" (cached). Returns 'internal' for private IPs. */
  private async geoLookup(ip: string | null): Promise<string | null> {
    if (!ip) return null;
    if (this.isPrivateIp(ip)) return 'internal';
    if (this.geoCache.has(ip)) return this.geoCache.get(ip)!;
    try {
      const { data } = await axios.get(`https://ipwho.is/${ip}?fields=success,city,country`, {
        timeout: 2500,
      });
      if (data?.success) {
        const loc = [data.city, data.country].filter(Boolean).join(', ') || null;
        if (loc) this.geoCache.set(ip, loc);
        return loc;
      }
    } catch {
      /* ignore — geo is best-effort */
    }
    return null;
  }

  private async enrichGeo<T extends { ipAddress: string | null; location?: string | null }>(
    sessions: T[],
  ): Promise<T[]> {
    await Promise.all(
      sessions.map(async (s) => {
        s.location = await this.geoLookup(s.ipAddress);
      }),
    );
    return sessions;
  }

  /** All active sessions in the realm (aggregated across the project's clients). */
  async listRealmSessions(realmName: string) {
    await this.ensureAuth();
    const baseUrl = this.config.get<string>('keycloak.url');
    const adminToken = await this.getAdminAccessToken();
    const headers = { Authorization: `Bearer ${adminToken}` };
    const clients = await this.client.clients.find({ realm: realmName });
    const wanted = clients.filter(
      (c) => c.clientId?.endsWith('-anon') || c.clientId?.endsWith('-service'),
    );
    const byId = new Map<string, any>();
    for (const c of wanted) {
      try {
        const { data } = await axios.get(
          `${baseUrl}/admin/realms/${realmName}/clients/${c.id}/user-sessions?first=0&max=200`,
          { headers },
        );
        for (const s of data || []) {
          if (!byId.has(s.id)) {
            byId.set(s.id, {
              id: s.id,
              userId: s.userId ?? null,
              username: s.username ?? null,
              ipAddress: s.ipAddress ?? null,
              start: s.start ?? null,
              lastAccess: s.lastAccess ?? null,
              clients: s.clients ? Object.values(s.clients) : [],
            });
          }
        }
      } catch {
        /* skip this client */
      }
    }
    const arr = Array.from(byId.values()).sort((a, b) => (b.lastAccess || 0) - (a.lastAccess || 0));
    return this.enrichGeo(arr);
  }

  /** Credentials configured for a user (password / otp / webauthn). */
  async getUserCredentials(realmName: string, userId: string) {
    await this.ensureAuth();
    const creds = await this.client.users.getCredentials({ realm: realmName, id: userId });
    return (creds || []).map((c: any) => ({
      id: c.id,
      type: c.type,
      userLabel: c.userLabel ?? null,
      createdDate: c.createdDate ?? null,
    }));
  }

  /** Remove a credential (used to reset a user's MFA factor). */
  async removeUserCredential(realmName: string, userId: string, credentialId: string) {
    await this.ensureAuth();
    await this.client.users.deleteCredential({ realm: realmName, id: userId, credentialId });
    return { message: 'Credential removed' };
  }

  /** Users that have at least one MFA factor (OTP / WebAuthn) enrolled. */
  async listMfaUsers(realmName: string) {
    await this.ensureAuth();
    const users = await this.client.users.find({ realm: realmName, max: 200 });
    const out: any[] = [];
    for (const u of users) {
      if (!u.id) continue;
      try {
        const creds = await this.client.users.getCredentials({ realm: realmName, id: u.id });
        const factors = (creds || []).filter((c: any) => c.type && c.type !== 'password');
        if (factors.length) {
          out.push({
            id: u.id,
            email: u.email,
            firstName: u.firstName,
            lastName: u.lastName,
            factors: factors.map((c: any) => ({
              id: c.id,
              type: c.type,
              userLabel: c.userLabel ?? null,
              createdDate: c.createdDate ?? null,
            })),
          });
        }
      } catch {
        /* skip */
      }
    }
    return out;
  }

  /** Brute-force / lockout + password policy for the realm. */
  async getRealmPolicies(realmName: string) {
    await this.ensureAuth();
    const r = await this.client.realms.findOne({ realm: realmName });
    return {
      bruteForceProtected: !!r?.bruteForceProtected,
      permanentLockout: !!r?.permanentLockout,
      failureFactor: r?.failureFactor ?? 30,
      waitIncrementSeconds: r?.waitIncrementSeconds ?? 60,
      maxFailureWaitSeconds: r?.maxFailureWaitSeconds ?? 900,
      passwordPolicy: r?.passwordPolicy ?? '',
      // Rotation with reuse detection: a refresh token works once (#246).
      revokeRefreshToken: !!r?.revokeRefreshToken && (r?.refreshTokenMaxReuse ?? 0) === 0,
    };
  }

  async updateRealmPolicies(realmName: string, data: Record<string, any>) {
    await this.ensureAuth();
    const update: Record<string, any> = {};
    for (const k of [
      'bruteForceProtected',
      'permanentLockout',
      'failureFactor',
      'waitIncrementSeconds',
      'maxFailureWaitSeconds',
      'passwordPolicy',
      'revokeRefreshToken',
      'refreshTokenMaxReuse',
    ]) {
      if (data[k] !== undefined) update[k] = data[k];
    }
    await this.client.realms.update({ realm: realmName }, update);
    this.logger.log(`Realm "${realmName}" policies updated`);
    return { message: 'Policies updated' };
  }

  // ── Passkeys (WebAuthn passwordless) on the realm's hosted login ──

  static readonly PASSKEY_FLOW_ALIAS = 'basefyio-passkey-browser';
  static readonly PASSKEY_REQUIRED_ACTION = 'webauthn-register-passwordless';
  static readonly PASSKEY_AUTHENTICATOR = 'webauthn-authenticator-passwordless';
  /** Realm attribute: the browser flow that was bound before passkeys were turned on. */
  static readonly PASSKEY_PREVIOUS_FLOW_ATTR = 'basefyio.passkey.previousBrowserFlow';
  /** Realm attribute: 'true' when enabling passkeys is what switched the required action on. */
  static readonly PASSKEY_ACTION_ENABLED_ATTR = 'basefyio.passkey.enabledRequiredAction';

  private async passkeyAdmin(realmName: string) {
    const baseUrl = this.config.get<string>('keycloak.url');
    const adminToken = await this.getAdminAccessToken();
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const realmUrl = `${baseUrl}/admin/realms/${encodeURIComponent(realmName)}`;
    return { headers, realmUrl, authBase: `${realmUrl}/authentication` };
  }

  /**
   * Lets the realm's end users sign in with a passkey on the hosted login page. Idempotent:
   * a second call writes nothing that is already right and never creates a second flow.
   *
   *  1. The WebAuthn Passwordless policy: user verification required, discoverable credential
   *     (resident key) required, ES256 + RS256, relying-party name = the project name. The
   *     relying-party id stays empty, so it is the Keycloak hostname the browser sees.
   *  2. The `webauthn-register-passwordless` required action is registered and enabled.
   *  3. A copy of the realm's current browser flow (`basefyio-passkey-browser`) with the
   *     WebAuthn Passwordless authenticator as an ALTERNATIVE at the top level, placed after the
   *     identity-provider redirector (so `kc_idp_hint` social sign-in is unchanged) and before
   *     the username/password forms, which stay reachable through "Try another way".
   *  4. That flow is bound as the browser flow; the previous binding is kept in a realm
   *     attribute so disablePasskeys can restore it.
   * The flow is bound last, so a failure part-way leaves the realm signing in as before.
   */
  async enablePasskeys(realmName: string, rpEntityName: string): Promise<{ flowAlias: string; previousBrowserFlow: string; changed: string[] }> {
    const alias = KeycloakAdminService.PASSKEY_FLOW_ALIAS;
    const { headers, realmUrl, authBase } = await this.passkeyAdmin(realmName);
    const changed: string[] = [];
    const { data: realm } = await axios.get(realmUrl, { headers });

    // 1. Policy
    const name = String(rpEntityName ?? '').trim().slice(0, 100) || 'basefyio';
    const policy: Record<string, unknown> = {
      webAuthnPolicyPasswordlessRpEntityName: name,
      webAuthnPolicyPasswordlessSignatureAlgorithms: ['ES256', 'RS256'],
      webAuthnPolicyPasswordlessUserVerificationRequirement: 'required',
      webAuthnPolicyPasswordlessRequireResidentKey: 'Yes',
    };
    const policyDiff = Object.keys(policy).some((k) => JSON.stringify(realm?.[k]) !== JSON.stringify(policy[k]));
    if (policyDiff) {
      await axios.put(realmUrl, policy, { headers });
      changed.push('policy');
    }

    // 2. Required action
    const raAlias = KeycloakAdminService.PASSKEY_REQUIRED_ACTION;
    const raUrl = `${authBase}/required-actions/${raAlias}`;
    let action: any = null;
    try {
      ({ data: action } = await axios.get(raUrl, { headers }));
    } catch (err: any) {
      if (err?.response?.status !== 404) throw err;
    }
    if (!action) {
      await axios.post(`${authBase}/register-required-action`, { providerId: raAlias, name: 'Webauthn Register Passwordless' }, { headers });
      ({ data: action } = await axios.get(raUrl, { headers }));
      changed.push('required-action-registered');
    }
    let actionSwitchedOn = false;
    if (!action?.enabled) {
      await axios.put(raUrl, { ...action, enabled: true }, { headers });
      actionSwitchedOn = true;
      changed.push('required-action-enabled');
    }

    // 3. Flow: create once, then make sure the authenticator is in place.
    const boundBefore: string = realm?.browserFlow || 'browser';
    const { data: flows } = await axios.get(`${authBase}/flows`, { headers });
    if (!(flows || []).some((f: any) => f.alias === alias)) {
      const source = boundBefore === alias ? 'browser' : boundBefore;
      await axios.post(`${authBase}/flows/${encodeURIComponent(source)}/copy`, { newName: alias }, { headers });
      changed.push('flow-created');
    }
    const execUrl = `${authBase}/flows/${encodeURIComponent(alias)}/executions`;
    const topLevel = async () => ((await axios.get(execUrl, { headers })).data || []).filter((e: any) => (e.level ?? 0) === 0);
    let execs = await topLevel();
    let mine = execs.find((e: any) => e.providerId === KeycloakAdminService.PASSKEY_AUTHENTICATOR);
    if (!mine) {
      await axios.post(`${execUrl}/execution`, { provider: KeycloakAdminService.PASSKEY_AUTHENTICATOR }, { headers });
      execs = await topLevel();
      mine = execs.find((e: any) => e.providerId === KeycloakAdminService.PASSKEY_AUTHENTICATOR);
      if (!mine) throw new Error('Keycloak did not add the WebAuthn Passwordless authenticator to the flow');
      changed.push('authenticator-added');
    }
    if (mine.requirement !== 'ALTERNATIVE') {
      await axios.put(execUrl, { ...mine, requirement: 'ALTERNATIVE' }, { headers });
      changed.push('authenticator-alternative');
    }
    // Before the first top-level sub-flow (the username/password forms).
    const formsAt = execs.findIndex((e: any) => e.authenticationFlow === true);
    const mineAt = execs.findIndex((e: any) => e.id === mine.id);
    if (formsAt >= 0 && mineAt > formsAt) {
      for (let i = 0; i < mineAt - formsAt; i++) {
        await axios.post(`${authBase}/executions/${mine.id}/raise-priority`, {}, { headers });
      }
      changed.push('authenticator-moved');
    }

    // 4. Bind, remembering what was bound.
    if (realm?.browserFlow !== alias) {
      const attributes: Record<string, string> = {
        ...((realm?.attributes ?? {}) as Record<string, string>),
        [KeycloakAdminService.PASSKEY_PREVIOUS_FLOW_ATTR]: boundBefore,
        [KeycloakAdminService.PASSKEY_ACTION_ENABLED_ATTR]: actionSwitchedOn ? 'true' : 'false',
      };
      await axios.put(realmUrl, { browserFlow: alias, attributes }, { headers });
      changed.push('flow-bound');
    }
    this.logger.log(`Passkeys on for realm "${realmName}"${changed.length ? `: ${changed.join(', ')}` : ' (already set)'}`);
    const previous = realm?.browserFlow === alias
      ? (realm?.attributes?.[KeycloakAdminService.PASSKEY_PREVIOUS_FLOW_ATTR] || 'browser')
      : boundBefore;
    return { flowAlias: alias, previousBrowserFlow: previous, changed };
  }

  /**
   * Undoes enablePasskeys: binds the browser flow that was bound before (falling back to the
   * built-in `browser` when that flow no longer exists), and switches the required action off
   * again only when enabling is what switched it on. The copied flow, the policy and the users'
   * registered passkeys stay, unbound and unused, so turning passkeys back on reuses them.
   * A realm that was never switched on is not written to.
   */
  async disablePasskeys(realmName: string): Promise<{ restoredBrowserFlow: string | null; changed: string[] }> {
    const alias = KeycloakAdminService.PASSKEY_FLOW_ALIAS;
    const { headers, realmUrl, authBase } = await this.passkeyAdmin(realmName);
    const changed: string[] = [];
    const { data: realm } = await axios.get(realmUrl, { headers });
    const attrs = (realm?.attributes ?? {}) as Record<string, string>;
    if (realm?.browserFlow !== alias) {
      return { restoredBrowserFlow: null, changed };
    }
    let previous = attrs[KeycloakAdminService.PASSKEY_PREVIOUS_FLOW_ATTR] || 'browser';
    const { data: flows } = await axios.get(`${authBase}/flows`, { headers });
    if (previous === alias || !(flows || []).some((f: any) => f.alias === previous)) previous = 'browser';
    await axios.put(
      realmUrl,
      {
        browserFlow: previous,
        attributes: {
          ...attrs,
          [KeycloakAdminService.PASSKEY_PREVIOUS_FLOW_ATTR]: '',
          [KeycloakAdminService.PASSKEY_ACTION_ENABLED_ATTR]: '',
        },
      },
      { headers },
    );
    changed.push('flow-restored');
    if (attrs[KeycloakAdminService.PASSKEY_ACTION_ENABLED_ATTR] === 'true') {
      const raUrl = `${authBase}/required-actions/${KeycloakAdminService.PASSKEY_REQUIRED_ACTION}`;
      const { data: action } = await axios.get(raUrl, { headers });
      if (action?.enabled) {
        await axios.put(raUrl, { ...action, enabled: false }, { headers });
        changed.push('required-action-disabled');
      }
    }
    this.logger.log(`Passkeys off for realm "${realmName}": browser flow back to "${previous}"`);
    return { restoredBrowserFlow: previous, changed };
  }

  async createUser(
    realmName: string,
    data: { email: string; password: string; firstName?: string; lastName?: string; username?: string; id?: string },
  ) {
    await this.ensureAuth();
    if (data.id) return this.createUserWithId(realmName, { ...data, id: data.id });

    const created = await this.client.users.create({
      realm: realmName,
      username: data.email,
      email: data.email,
      // Keycloak 24's User Profile requires firstName/lastName; empty values make
      // the password grant fail with "Account is not fully set up". Fall back to
      // the email local part so the account is always login-ready.
      firstName: data.firstName?.trim() || data.email.split('@')[0] || 'user',
      lastName: data.lastName?.trim() || data.email.split('@')[0] || 'user',
      enabled: true,
      emailVerified: true,
      // Explicitly clear required actions so the realm's DEFAULT required actions
      // (e.g. VERIFY_EMAIL / UPDATE_PASSWORD on older realms) aren't auto-applied,
      // which would make the password grant fail with invalid_grant on signin.
      requiredActions: [],
      credentials: [
        { type: 'password', value: data.password, temporary: false },
      ],
    });

    this.logger.log(`User "${data.email}" created in realm "${realmName}"`);
    const createdId = (created as { id?: string } | undefined)?.id;
    this.realmUserChanged(realmName, createdId, 'upsert');
    if (createdId) emitAuthUserEvent({ realm: realmName, userId: createdId, event: 'user.created' });
    return { message: `User created in realm`, id: createdId };
  }

  /**
   * A user under the id they had elsewhere, so rows that name it still match. The create endpoint
   * ignores a given id and mints its own; the partial import keeps it. The password is set
   * afterwards, because the import reports a refused one as a server error; when it is refused the
   * half-made account goes away again.
   */
  private async createUserWithId(
    realmName: string,
    data: { id: string; email: string; password: string; firstName?: string; lastName?: string },
  ) {
    const local = data.email.split('@')[0] || 'user';
    const id = data.id.toLowerCase();
    let result: ImportedRealmUserResult | undefined;
    try {
      [result] = await this.importRealmUsers(realmName, [
        {
          id,
          username: data.email,
          email: data.email,
          firstName: data.firstName?.trim() || local,
          lastName: data.lastName?.trim() || local,
          enabled: true,
          emailVerified: true,
        },
      ]);
    } catch (err: any) {
      if ((err?.response?.status ?? err?.status) !== 409) throw err;
      throw new ConflictException('This id is already used by another user. Leave the id out to create the user with a new one.');
    }
    if (result?.action !== 'ADDED' || result.id !== id) {
      throw new ConflictException(coded('PROJECT_USER_EMAIL_TAKEN', 'A user with this email already exists in this project'));
    }
    try {
      await this.resetUserPasswordInRealm(realmName, id, data.password);
    } catch (err) {
      await this.client.users.del({ realm: realmName, id }).catch((e: any) =>
        this.logger.warn(`User ${id} left without a password in realm "${realmName}": ${e?.message ?? e}`),
      );
      throw err;
    }
    this.logger.log(`User "${data.email}" created in realm "${realmName}" with a given id`);
    this.realmUserChanged(realmName, id, 'upsert');
    emitAuthUserEvent({ realm: realmName, userId: id, event: 'user.created' });
    return { message: `User created in realm`, id };
  }

  async createProjectUser(
    realmName: string,
    /** Without a password the user can only sign in through a mailed link (invite, magic link). */
    data: { email: string; password?: string; firstName?: string; lastName?: string },
    /**
     * Whether the address counts as confirmed. Required, never defaulted: this flag is what a
     * token's `email_verified` claim reports, and consumers use it to decide whether an address
     * really belongs to the person holding the token. Only a caller that has proven control of the
     * address (or a project that opted out of verification) may pass true.
     */
    emailVerified: boolean,
    /**
     * Custom attributes; `app_metadata` and `user_metadata` are what the GoTrue claim mappers
     * copy into the tokens, so they are always written (defaulted when the caller sends none)
     * and always as one JSON document each.
     */
    metadata: { app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown>; phone?: string } = {},
  ): Promise<string> {
    await this.ensureAuth();
    await this.ensureUnmanagedAttributes(realmName);

    const attributes: Record<string, string[]> = {
      app_metadata: [JSON.stringify(metadata.app_metadata ?? DEFAULT_APP_METADATA)],
      user_metadata: [JSON.stringify(metadata.user_metadata ?? {})],
      ...(metadata.phone ? { phoneNumber: [metadata.phone] } : {}),
    };

    const { id } = await this.client.users.create({
      realm: realmName,
      username: data.email,
      email: data.email,
      // Keycloak 24's User Profile requires firstName/lastName; empty values make
      // the password grant fail with "Account is not fully set up". Fall back to
      // the email local part so the account is always login-ready.
      firstName: data.firstName?.trim() || data.email.split('@')[0] || 'user',
      lastName: data.lastName?.trim() || data.email.split('@')[0] || 'user',
      enabled: true,
      // Never unconditionally true. A self-registered address is unconfirmed until the
      // project's OTP flow (verifyEmail / magic link) proves the person controls it; marking it
      // verified here put `email_verified: true` in the tokens of accounts registered under
      // somebody else's address.
      emailVerified,
      requiredActions: [],
      attributes,
      credentials: data.password
        ? [{ type: 'password', value: data.password, temporary: false }]
        : [],
    });

    this.logger.log(`Project user "${data.email}" created in realm "${realmName}" (${id})`);
    this.realmUserChanged(realmName, id, 'upsert');
    emitAuthUserEvent({ realm: realmName, userId: id, event: 'user.created' });
    return id;
  }

  /** The whole Keycloak representation (attributes included), or null. */
  async getRealmUserRepresentation(realmName: string, userId: string) {
    await this.ensureAuth();
    const user = await this.client.users.findOne({ realm: realmName, id: userId });
    return user ?? null;
  }

  /**
   * One page of a realm's users with their attributes, and the realm's user count — what
   * `GET /auth/v1/admin/users` lists. `first` is an offset, `max` the page size.
   */
  async listRealmUsersPage(realmName: string, first: number, max: number) {
    await this.ensureAuth();
    const [users, total] = await Promise.all([
      this.client.users.find({ realm: realmName, first, max, briefRepresentation: false }),
      this.client.users.count({ realm: realmName }),
    ]);
    return { users, total };
  }

  /**
   * Replace some of a user's custom attributes, keeping the rest. Values are lists of strings,
   * as Keycloak stores them; an empty list removes the attribute.
   */
  /**
   * Keycloak 24+ (User Profile) treats a user update without email/firstName/lastName as
   * clearing them and adds VERIFY_PROFILE, after which a password grant answers
   * "Account is not fully set up". Every attribute-only update must carry these back.
   * `enabled` is left out on purpose: Keycloak reports a user locked for a moment (too many wrong
   * passwords) as disabled, and writing that back would disable the account for good.
   */
  private static profileFields(current: {
    username?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
    emailVerified?: boolean;
  }): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of ['username', 'email', 'firstName', 'lastName', 'emailVerified'] as const) {
      if (current[k] !== undefined) out[k] = current[k];
    }
    return out;
  }

  async setRealmUserAttributes(
    realmName: string,
    userId: string,
    attributes: Record<string, string[]>,
  ): Promise<void> {
    await this.ensureAuth();
    await this.ensureUnmanagedAttributes(realmName);
    const current = await this.client.users.findOne({ realm: realmName, id: userId });
    if (!current?.id) throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    const merged: Record<string, unknown> = { ...(current.attributes || {}) };
    for (const [k, v] of Object.entries(attributes)) {
      if (v.length === 0) delete merged[k];
      else merged[k] = v;
    }
    await this.client.users.update(
      { realm: realmName, id: userId },
      { ...KeycloakAdminService.profileFields(current), attributes: merged },
    );
    this.realmUserChanged(realmName, userId, 'upsert');
  }

  /** The JSON document in a user attribute, or `{}` when absent or unparsable. */
  static readJsonAttribute(
    user: { attributes?: Record<string, unknown> } | null | undefined,
    name: string,
  ): Record<string, unknown> {
    const raw = (user?.attributes as any)?.[name];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text !== 'string' || !text) return {};
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * Write a user's `app_metadata` / `user_metadata`. Merged into what is stored (a key set to
   * null is removed), so two callers updating different keys do not overwrite each other;
   * `replace` writes the given documents as they are. Always one JSON document per attribute —
   * the claim mappers copy the attribute verbatim, and a non-JSON value there breaks every
   * token of the user.
   */
  async setRealmUserMetadata(
    realmName: string,
    userId: string,
    data: { app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> },
    mode: 'merge' | 'replace' = 'merge',
  ): Promise<{ app_metadata: Record<string, unknown>; user_metadata: Record<string, unknown> }> {
    await this.ensureAuth();
    await this.ensureUnmanagedAttributes(realmName);
    const current = await this.client.users.findOne({ realm: realmName, id: userId });
    if (!current?.id) throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));

    const merge = (stored: Record<string, unknown>, patch?: Record<string, unknown>) => {
      if (!patch) return stored;
      if (mode === 'replace') return { ...patch };
      const out = { ...stored };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) delete out[k];
        else out[k] = v;
      }
      return out;
    };
    const app_metadata = merge(
      { ...DEFAULT_APP_METADATA, ...KeycloakAdminService.readJsonAttribute(current, 'app_metadata') },
      data.app_metadata,
    );
    const user_metadata = merge(KeycloakAdminService.readJsonAttribute(current, 'user_metadata'), data.user_metadata);

    await this.client.users.update(
      { realm: realmName, id: userId },
      {
        ...KeycloakAdminService.profileFields(current),
        attributes: {
          ...(current.attributes || {}),
          app_metadata: [JSON.stringify(app_metadata)],
          user_metadata: [JSON.stringify(user_metadata)],
        },
      },
    );
    this.realmUserChanged(realmName, userId, 'upsert');
    return { app_metadata, user_metadata };
  }

  /**
   * Tokens for a user who has not typed a password: a mailed link, an invitation, a step-up
   * to aal2 (docs/specs/supabase-compat-auth.md §6, option A).
   *
   * Keycloak's token exchange would be the natural tool, but it is a preview feature behind a
   * start-up flag — a restart this platform does not do for an app deploy. The admin API's
   * impersonation endpoint needs no flag on 24 or 26: it answers with the cookies of a browser
   * session for the user, and an authorization request made with those cookies and
   * `prompt=none` yields a code, which the ordinary code exchange turns into tokens for the
   * client named. The session is a real one — refresh and logout work on it like any other.
   *
   * `redirectUri` must be registered on the client (ensureAnonClientRedirectUri). Fails with a
   * 503 that says what to do when impersonation is not allowed for the admin account.
   */
  async mintSessionForUser(
    realmName: string,
    userId: string,
    clientId: string,
    redirectUri: string,
  ): Promise<MintedTokens> {
    const baseUrl = (this.config.get<string>('keycloak.url') || '').replace(/\/+$/, '');
    const unavailable = (why: string) =>
      new ServiceUnavailableException(
        `Cannot create a session without a password: Keycloak impersonation is unavailable for realm "${realmName}" (${why}). ` +
          'Allow the admin account to impersonate users of this realm, then run POST /api/projects/:projectId/auth/repair.',
      );

    let cookies: string;
    try {
      const adminToken = await this.getAdminAccessToken();
      const res = await axios.post(
        `${baseUrl}/admin/realms/${realmName}/users/${userId}/impersonation`,
        {},
        {
          headers: { Authorization: `Bearer ${adminToken}` },
          maxRedirects: 0,
          validateStatus: () => true,
        },
      );
      if (res.status >= 400) {
        throw unavailable(`impersonation answered ${res.status}${res.data?.errorMessage ? `: ${res.data.errorMessage}` : ''}`);
      }
      const setCookie = (res.headers['set-cookie'] ?? []) as string[];
      cookies = setCookie.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
      if (!cookies.includes('KEYCLOAK_IDENTITY')) throw unavailable('no identity cookie came back');
    } catch (err: any) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw unavailable(err?.message ?? String(err));
    }

    const authParams = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'none',
      redirect_uri: redirectUri,
    });
    const auth = await axios.get(
      `${baseUrl}/realms/${realmName}/protocol/openid-connect/auth?${authParams.toString()}`,
      { headers: { Cookie: cookies }, maxRedirects: 0, validateStatus: () => true },
    );
    const location = String(auth.headers['location'] ?? '');
    let code: string | null = null;
    let oauthError: string | null = null;
    try {
      const url = new URL(location, redirectUri);
      code = url.searchParams.get('code');
      oauthError = url.searchParams.get('error_description') ?? url.searchParams.get('error');
    } catch {
      /* no usable Location */
    }
    if (!code) {
      throw unavailable(
        oauthError
          ? `the authorization request answered "${oauthError}"`
          : `the authorization request answered ${auth.status} without a code`,
      );
    }

    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
    });
    const token = await axios.post(
      `${baseUrl}/realms/${realmName}/protocol/openid-connect/token`,
      tokenParams.toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, validateStatus: () => true },
    );
    if (token.status >= 400 || !token.data?.access_token) {
      throw unavailable(`the code exchange answered ${token.status}: ${token.data?.error_description ?? token.data?.error ?? 'no token'}`);
    }
    return {
      accessToken: token.data.access_token,
      refreshToken: token.data.refresh_token,
      expiresIn: token.data.expires_in,
      tokenType: token.data.token_type || 'Bearer',
    };
  }

  async deleteUser(realmName: string, userId: string) {
    await this.ensureAuth();
    await this.client.users.del({ realm: realmName, id: userId });
    this.logger.log(`User "${userId}" deleted from realm "${realmName}"`);
    this.realmUserChanged(realmName, userId, 'delete');
    emitAuthUserEvent({ realm: realmName, userId, event: 'user.deleted' });
    return { message: 'User deleted' };
  }

  async getRealmUserById(realmName: string, userId: string) {
    await this.ensureAuth();
    const user = await this.client.users.findOne({ realm: realmName, id: userId });
    if (!user) return null;
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      emailVerified: user.emailVerified,
      enabled: user.enabled,
      phoneNumber: (user.attributes as any)?.phoneNumber?.[0] ?? null,
      phoneVerified: (user.attributes as any)?.phoneVerified?.[0] === 'true',
      createdTimestamp: user.createdTimestamp,
    };
  }

  async findUserInRealm(realmName: string, email: string) {
    await this.ensureAuth();
    const norm = (email || '').trim().toLowerCase();
    // `exact: true` on email has been observed to miss existing users on some
    // realms (returns 0 while a broad search returns the user). Fall back to a
    // non-exact search and match the email case-insensitively. Reliability here
    // matters: it backs both the duplicate-email guard and signin's
    // email→username self-heal.
    let users = await this.client.users.find({ realm: realmName, email, exact: true });
    if (!users.length) {
      users = await this.client.users.find({ realm: realmName, email });
    }
    if (!users.length) {
      users = await this.client.users.find({ realm: realmName, search: email });
    }
    // Only the account whose address (or username) is this one. The broad searches above
    // match substrings, and returning their first hit handed `bob@x.com`'s account to a
    // request for `ob@x.com` — a magic link or reset code for one user mailed to another.
    const same = (v?: string) => (v || '').trim().toLowerCase() === norm;
    return users.find((u) => same(u.email)) || users.find((u) => same(u.username)) || null;
  }

  async findUserByEmailInRealm(realm: string, email: string) {
    await this.ensureAuth();
    const users = await this.client.users.find({ realm, email, exact: true });
    return users[0] || null;
  }

  async setEmailVerified(realmName: string, userId: string) {
    await this.ensureAuth();
    await this.client.users.update(
      { realm: realmName, id: userId },
      { emailVerified: true },
    );
    this.logger.log(`Email verified for user ${userId} in realm "${realmName}"`);
    this.realmUserChanged(realmName, userId, 'upsert');
  }

  /**
   * Clear the things that make a realm user's password grant fail with
   * invalid_grant despite a correct password: an unverified email (when the
   * realm enforces verification) and pending required actions (VERIFY_EMAIL /
   * UPDATE_PASSWORD auto-applied from realm defaults). Used by signin self-heal.
   */
  async clearRealmUserLoginBlockers(realmName: string, userId: string): Promise<void> {
    await this.ensureAuth();
    const u = await this.client.users.findOne({ realm: realmName, id: userId });
    const local = (u?.email || u?.username || 'user').split('@')[0] || 'user';
    // Deliberately leaves emailVerified alone. This runs on a failed sign-in, and flipping it
    // here marked any unverified account as verified as soon as someone typed a password for it.
    const update: Record<string, unknown> = { requiredActions: [] };
    // Keycloak 24 User Profile requires firstName/lastName; fill them if empty so
    // the grant stops failing with "Account is not fully set up".
    if (!u?.firstName?.trim()) update.firstName = local;
    if (!u?.lastName?.trim()) update.lastName = local;
    await this.client.users.update({ realm: realmName, id: userId }, update);
    this.logger.log(`Cleared login blockers for user ${userId} in realm "${realmName}"`);
  }

  async resetRealmUserPassword(realmName: string, userId: string, newPassword: string) {
    await this.ensureAuth();
    await this.client.users.resetPassword({
      realm: realmName,
      id: userId,
      credential: { type: 'password', value: newPassword, temporary: false },
    });
    this.logger.log(`Password reset for user ${userId} in realm "${realmName}"`);
  }

  /**
   * Ensure a realm client has direct access grants (password grant) enabled.
   * Legacy project realms created before this was the default would reject the
   * SDK /auth/signin password flow with "Client not allowed for direct access
   * grants". Returns true if the client now allows it. Best-effort.
   */
  /** Realms whose anon client is known to carry the auth_time mapper in this process. */
  private readonly authTimeMapped = new Set<string>();

  /**
   * Ensure a realm client puts `auth_time` in its access tokens. Realms created before
   * AUTH_TIME_MAPPER was part of createClients get it here, on their first sign-in.
   * Best-effort and cached per process: a failure only means the claim is still missing, never
   * a failed sign-in.
   *
   * Limit: Keycloak (24 and 26 alike) writes the AUTH_TIME session note only when a browser
   * sign-in completes, so tokens from the SDK's password grant still carry no auth_time
   * (test/keycloak-compat.test.mjs).
   */
  async ensureRealmClientAuthTimeMapper(realmName: string, clientId: string): Promise<void> {
    const key = `${realmName}/${clientId}`;
    if (this.authTimeMapped.has(key)) return;
    try {
      await this.ensureAuth();
      const clients = await this.client.clients.find({ realm: realmName, clientId });
      const c = clients[0];
      if (!c?.id) return;
      const mappers = await this.client.clients.listProtocolMappers({ realm: realmName, id: c.id });
      if (!mappers.some((m) => m.name === AUTH_TIME_MAPPER.name)) {
        await this.client.clients.addProtocolMapper({ realm: realmName, id: c.id }, AUTH_TIME_MAPPER);
        this.logger.log(`Added auth_time mapper to "${clientId}" in realm "${realmName}"`);
      }
      this.authTimeMapped.add(key);
    } catch (err: any) {
      this.logger.warn(
        `Could not ensure auth_time mapper for "${clientId}" in "${realmName}": ${err?.message ?? err}`,
      );
    }
  }

  async ensureRealmClientDirectGrant(realmName: string, clientId: string): Promise<boolean> {
    // SEC-1218-22: the aal2 client never takes the password grant again; the sign-in self-heal
    // must not reopen what hardenAal2Client closed.
    if (clientId === realmPublicClientId(realmName, 'aal2') && this.aal2Hardening() !== 'off') {
      this.logger.warn(`Refused to enable direct access grants on "${clientId}" in "${realmName}" (SEC-1218-22)`);
      return false;
    }
    await this.ensureAuth();
    try {
      const clients = await this.client.clients.find({ realm: realmName, clientId });
      const c = clients[0];
      if (!c?.id) return false;
      if (c.directAccessGrantsEnabled) return true;
      await this.client.clients.update(
        { realm: realmName, id: c.id },
        { directAccessGrantsEnabled: true },
      );
      this.logger.log(`Enabled direct access grants on "${clientId}" in realm "${realmName}"`);
      return true;
    } catch (err: any) {
      this.logger.warn(
        `Could not enable direct access grants for "${clientId}" in "${realmName}": ${err?.message ?? err}`,
      );
      return false;
    }
  }

  async resetUserPasswordInRealm(
    realm: string,
    keycloakUserId: string,
    newPassword: string,
  ): Promise<void> {
    await this.ensureAuth();
    await this.client.users.resetPassword({
      realm,
      id: keycloakUserId,
      credential: { type: 'password', value: newPassword, temporary: false },
    });
    this.logger.log(`Password reset for user ${keycloakUserId} in realm "${realm}"`);
  }

  /**
   * Keycloak 24's declarative User Profile rejects attributes that aren't
   * declared, unless the realm opts in to unmanaged attributes. Phone is stored
   * as a custom attribute, so enable `unmanagedAttributePolicy=ADMIN_EDIT`
   * (idempotent) before writing it — otherwise the user update fails with a 400.
   */
  async ensureUnmanagedAttributes(realmName: string): Promise<void> {
    try {
      const baseUrl = this.config.get<string>('keycloak.url');
      const adminToken = await this.getAdminAccessToken();
      const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
      const url = `${baseUrl}/admin/realms/${realmName}/users/profile`;
      const { data: profile } = await axios.get(url, { headers });
      if (profile?.unmanagedAttributePolicy) return; // already enabled
      await axios.put(url, { ...profile, unmanagedAttributePolicy: 'ADMIN_EDIT' }, { headers });
      this.logger.log(`Enabled unmanaged attributes (ADMIN_EDIT) for realm "${realmName}"`);
    } catch (err: any) {
      // Non-fatal: the update below will surface a clear error if attributes are rejected.
      this.logger.warn(
        `Could not ensure unmanaged attributes for "${realmName}": ${err?.response?.status ?? err?.message}`,
      );
    }
  }

  /**
   * We sync username to the new email on email change (so email-based signin keeps
   * working). If the realm has `editUsernameAllowed=false` (Keycloak's default),
   * that update is rejected with `error-user-attribute-read-only`. Enable it
   * (idempotent) so the sync succeeds.
   */
  private async ensureEditUsername(realmName: string): Promise<void> {
    try {
      const baseUrl = this.config.get<string>('keycloak.url');
      const adminToken = await this.getAdminAccessToken();
      const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
      const url = `${baseUrl}/admin/realms/${realmName}`;
      const { data: realm } = await axios.get(url, { headers });
      if (realm?.editUsernameAllowed) return; // already enabled
      // Partial update only — round-tripping the full realm representation is
      // rejected by Keycloak (400). Keycloak merges the provided fields.
      await axios.put(url, { realm: realmName, editUsernameAllowed: true }, { headers });
      this.logger.log(`Enabled editUsernameAllowed for realm "${realmName}"`);
    } catch (err: any) {
      this.logger.warn(
        `Could not enable editUsernameAllowed for "${realmName}": ${err?.response?.status ?? err?.message}`,
      );
    }
  }

  async updateRealmUser(
    realmName: string,
    userId: string,
    data: {
      firstName?: string;
      lastName?: string;
      email?: string;
      enabled?: boolean;
      phoneNumber?: string;
      phoneVerified?: boolean;
      /** With a new email: whether it counts as confirmed (the dashboard's default, true). */
      emailVerified?: boolean;
    },
  ) {
    await this.ensureAuth();
    // Changing email syncs username → needs editUsernameAllowed on the realm.
    if (data.email !== undefined) await this.ensureEditUsername(realmName);
    // Keycloak 24+ (User Profile) clears profile fields a partial update omits and then
    // refuses the password grant ("Account is not fully set up"): start from what is there.
    const existing = await this.client.users.findOne({ realm: realmName, id: userId });
    const update: Record<string, any> = existing ? KeycloakAdminService.profileFields(existing) : {};
    if (data.firstName !== undefined) update.firstName = data.firstName;
    if (data.lastName !== undefined) update.lastName = data.lastName;
    // Sync username to the new email so SDK signin (which authenticates by email)
    // keeps working — see updateRealmUserEmail.
    // The dashboard sends the unchanged address along with every edit: that is not a change,
    // and must not mark the user confirmed.
    const emailChanged =
      data.email !== undefined &&
      String(data.email).trim().toLowerCase() !== String(existing?.email ?? '').trim().toLowerCase();
    if (emailChanged) {
      update.email = data.email;
      update.emailVerified = data.emailVerified ?? true;
      update.username = data.email;
    } else if (data.emailVerified !== undefined) {
      update.emailVerified = data.emailVerified;
    }
    if (data.enabled !== undefined) update.enabled = data.enabled;
    // Phone is stored as a user attribute (Keycloak has no native phone field).
    if (data.phoneNumber !== undefined || data.phoneVerified !== undefined) {
      await this.ensureUnmanagedAttributes(realmName);
      const attrs: Record<string, any> = { ...(existing?.attributes || {}) };
      if (data.phoneNumber !== undefined) attrs.phoneNumber = data.phoneNumber ? [data.phoneNumber] : [];
      if (data.phoneVerified !== undefined) attrs.phoneVerified = [String(!!data.phoneVerified)];
      update.attributes = attrs;
    }
    // Enabling or disabling by hand replaces a timed ban, so its end changes nothing any more.
    if (data.enabled !== undefined && (existing?.attributes as any)?.banned_until) {
      const { banned_until: _ended, ...rest } = (update.attributes ?? existing!.attributes) as Record<string, any>;
      update.attributes = rest;
    }
    try {
      await this.client.users.update({ realm: realmName, id: userId }, update);
    } catch (err: any) {
      const status = err?.response?.status ?? err?.responseData?.status ?? err?.status;
      const body = err?.response?.data;
      const message =
        body?.errorMessage || body?.error || err?.message || 'Failed to update user';
      this.logger.error(
        `updateRealmUser failed (realm="${realmName}", user=${userId}, status=${status}): ${
          body ? JSON.stringify(body) : message
        }`,
      );
      if (status === 409) {
        throw new ConflictException(coded('PROJECT_USER_LOGIN_TAKEN', 'That email or username is already in use'));
      }
      if (status === 400) {
        throw new BadRequestException(message);
      }
      throw err;
    }
    this.logger.log(`User ${userId} updated in realm "${realmName}"`);
    this.realmUserChanged(realmName, userId, 'upsert');
  }

  async updateRealmUserEmail(realmName: string, userId: string, newEmail: string) {
    await this.ensureAuth();
    // Keep username in sync with email. SDK signin authenticates by email, and
    // Keycloak's password grant resolves the literal username — so a username
    // left at the old email makes the user unable to sign in with their new one.
    await this.client.users.update(
      { realm: realmName, id: userId },
      { username: newEmail, email: newEmail, emailVerified: true },
    );
    this.logger.log(`Email changed for user ${userId} in realm "${realmName}" to "${newEmail}"`);
    this.realmUserChanged(realmName, userId, 'upsert');
  }

  // ── Anonymous end users ──

  /** Marks a throw-away identity created by anonymous sign-in. */
  private static readonly ANONYMOUS_ATTRIBUTE = 'is_anonymous';

  /**
   * Copies the attribute into the tokens of the realm's anon client as the
   * boolean claim `is_anonymous`, so row-level policies can read it through
   * `auth.jwt()`. Omitted when the attribute is absent, so other users' tokens
   * do not change.
   */
  private static readonly ANONYMOUS_CLAIM_MAPPER = {
    name: 'is_anonymous',
    protocol: 'openid-connect',
    protocolMapper: 'oidc-usermodel-attribute-mapper',
    config: {
      'user.attribute': 'is_anonymous',
      'claim.name': 'is_anonymous',
      'jsonType.label': 'boolean',
      'id.token.claim': 'true',
      'access.token.claim': 'true',
      'userinfo.token.claim': 'true',
      multivalued: 'false',
      'aggregate.attrs': 'false',
    },
  };

  /** Realms whose anon client is known to carry the is_anonymous mapper in this process. */
  private readonly anonymousClaimMapped = new Set<string>();

  isAnonymousUser(user: { attributes?: Record<string, unknown> } | null | undefined): boolean {
    const value = (user?.attributes as any)?.[KeycloakAdminService.ANONYMOUS_ATTRIBUTE];
    return Array.isArray(value) ? value[0] === 'true' : value === 'true' || value === true;
  }

  /** Idempotent and cached per process, like the auth_time mapper. */
  async ensureRealmClientAnonymousClaimMapper(realmName: string, clientId: string): Promise<void> {
    const key = `${realmName}/${clientId}`;
    if (this.anonymousClaimMapped.has(key)) return;
    await this.ensureAuth();
    const clients = await this.client.clients.find({ realm: realmName, clientId });
    const c = clients[0];
    if (!c?.id) {
      throw new BadRequestException(coded('AUTH_REALM_CLIENT_MISSING', `Client "${clientId}" does not exist in realm "${realmName}"`, { client: clientId, realm: realmName }));
    }
    const mappers = await this.client.clients.listProtocolMappers({ realm: realmName, id: c.id });
    const mapper = KeycloakAdminService.ANONYMOUS_CLAIM_MAPPER;
    if (!mappers.some((m) => m.name === mapper.name)) {
      await this.client.clients.addProtocolMapper({ realm: realmName, id: c.id }, mapper);
      this.logger.log(`Added is_anonymous mapper to "${clientId}" in realm "${realmName}"`);
    }
    this.anonymousClaimMapped.add(key);
  }

  /**
   * A user that exists only to hold a session. Keycloak 24's User Profile
   * requires a name and an email even here (a missing one re-triggers profile
   * verification on every grant, which fails the password grant), so the user
   * gets placeholders: a name that says what it is and an address under the
   * reserved `.invalid` domain that can never receive mail.
   */
  async createAnonymousUser(realmName: string, username: string, password: string): Promise<string> {
    await this.ensureAuth();
    await this.ensureUnmanagedAttributes(realmName);
    const { id } = await this.client.users.create({
      realm: realmName,
      username,
      email: `${username}@anonymous.invalid`,
      firstName: 'Anonymous',
      lastName: 'User',
      enabled: true,
      emailVerified: false,
      requiredActions: [],
      attributes: {
        [KeycloakAdminService.ANONYMOUS_ATTRIBUTE]: ['true'],
        anon_created_at: [new Date().toISOString()],
      },
      credentials: [{ type: 'password', value: password, temporary: false }],
    });
    this.logger.log(`Anonymous user "${username}" created in realm "${realmName}" (${id})`);
    this.realmUserChanged(realmName, id, 'upsert');
    emitAuthUserEvent({ realm: realmName, userId: id, event: 'user.created' });
    return id;
  }

  /**
   * Turn an anonymous user into an ordinary account in place: same Keycloak id,
   * so everything keyed on `auth.uid()` follows the person. Username tracks the
   * email as elsewhere (the password grant resolves the literal username).
   */
  async convertAnonymousUser(
    realmName: string,
    userId: string,
    data: {
      email: string;
      password: string;
      firstName?: string;
      lastName?: string;
      emailVerified: boolean;
    },
  ): Promise<void> {
    await this.ensureAuth();
    await this.ensureEditUsername(realmName);
    const current = await this.client.users.findOne({ realm: realmName, id: userId });
    if (!current?.id) throw new BadRequestException('Anonymous user not found');
    if (!this.isAnonymousUser(current)) {
      throw new BadRequestException('This user is not anonymous');
    }

    const attributes: Record<string, unknown> = { ...(current.attributes || {}) };
    delete attributes[KeycloakAdminService.ANONYMOUS_ATTRIBUTE];
    delete attributes.anon_created_at;
    const local = data.email.split('@')[0] || 'user';

    try {
      await this.client.users.update(
        { realm: realmName, id: userId },
        {
          username: data.email,
          email: data.email,
          emailVerified: data.emailVerified,
          firstName: data.firstName?.trim() || local,
          lastName: data.lastName?.trim() || local,
          attributes,
          requiredActions: [],
        },
      );
    } catch (err: any) {
      const status = err?.response?.status ?? err?.responseData?.status ?? err?.status;
      if (status === 409) throw new ConflictException('That email is already in use');
      throw err;
    }
    await this.client.users.resetPassword({
      realm: realmName,
      id: userId,
      credential: { type: 'password', value: data.password, temporary: false },
    });
    this.logger.log(`Anonymous user ${userId} in realm "${realmName}" converted to "${data.email}"`);
    this.realmUserChanged(realmName, userId, 'upsert');
  }

  /**
   * Delete anonymous users older than the cutoff. A session that old has outlived
   * its refresh token (the realm's SSO idle timeout is 30 days), so nothing can
   * reach the account any more. One page per call; run again for more.
   */
  async purgeAnonymousUsers(
    realmName: string,
    olderThanDays = 30,
    max = 500,
    dryRun = false,
  ): Promise<{ matched: number; deleted: number }> {
    await this.ensureAuth();
    const cutoff = Date.now() - olderThanDays * 86_400_000;
    const users = await this.client.users.find({
      realm: realmName,
      q: `${KeycloakAdminService.ANONYMOUS_ATTRIBUTE}:true`,
      max,
      briefRepresentation: false,
    } as any);
    const stale = users.filter(
      (u) => u.id && this.isAnonymousUser(u) && (u.createdTimestamp ?? 0) < cutoff,
    );
    let deleted = 0;
    if (!dryRun) {
      for (const u of stale) {
        try {
          await this.client.users.del({ realm: realmName, id: u.id! });
          deleted++;
          this.realmUserChanged(realmName, u.id, 'delete');
          if (u.id) emitAuthUserEvent({ realm: realmName, userId: u.id, event: 'user.deleted' });
        } catch (err: any) {
          this.logger.warn(`Could not delete anonymous user ${u.id}: ${err?.message ?? err}`);
        }
      }
      this.logger.log(`Purged ${deleted}/${stale.length} anonymous users from realm "${realmName}"`);
    }
    return { matched: stale.length, deleted };
  }

  /** Whether the user owns an authenticator enrolled through Keycloak itself (hosted login). */
  async userHasOtpCredential(realmName: string, userId: string): Promise<boolean> {
    await this.ensureAuth();
    const creds = await this.client.users.getCredentials({ realm: realmName, id: userId });
    return (creds || []).some((c: any) => c.type === 'otp');
  }

  async userHasPasswordCredential(realmName: string, userId: string): Promise<boolean> {
    await this.ensureAuth();
    const creds = await this.client.users.getCredentials({ realm: realmName, id: userId });
    return (creds || []).some((c: any) => c.type === 'password');
  }

  /** Whether the realm's brute-force detection has the user locked out right now. */
  async isUserLockedOut(realmName: string, userId: string): Promise<boolean> {
    await this.ensureAuth();
    const status = await this.client.attackDetection.findOne({ realm: realmName, id: userId });
    return status?.disabled === true;
  }

  /**
   * Create users with the ids they already carry elsewhere.
   *
   * The ordinary create endpoint always mints a new id, while an imported
   * project's rows, foreign keys and policies all name the old one — a user
   * created that way signs in as a stranger to their own data. The realm's
   * partial import keeps the id it is given. A user that already exists (same
   * username or email) is skipped, never overwritten, and its result carries
   * the id it actually has, so the caller can tell a kept identity from a clash.
   *
   * No credentials are written: the source's password hashes are in a format
   * Keycloak cannot verify, and wait in ImportedPasswordHash instead.
   */
  async importRealmUsers(
    realmName: string,
    users: ImportedRealmUser[],
  ): Promise<ImportedRealmUserResult[]> {
    await this.ensureAuth();
    // The metadata attributes are what the GoTrue claim mappers copy into tokens; the realm
    // must accept custom attributes before the import writes them.
    if (users.some((u) => u.attributes && Object.keys(u.attributes).length > 0)) {
      await this.ensureUnmanagedAttributes(realmName);
    }
    const res = await withLongKeycloakTimeout(() =>
      this.client.realms.partialImport({
        realm: realmName,
        rep: { ifResourceExists: 'SKIP', users: users.map((u) => ({ ...u, requiredActions: [] })) },
      }),
    );
    const results = (res?.results ?? [])
      .filter((r) => r.resourceType === 'USER')
      .map((r) => ({
        action: (r.action === 'ADDED' ? 'ADDED' : 'SKIPPED') as ImportedRealmUserResult['action'],
        username: r.resourceName,
        id: r.id,
      }));
    // No per-user notification: an import adds thousands at once. The auth.users copy
    // (#328) picks them up with its hourly reconcile or a backfill on request.
    return results;
  }

  // ── Platform user operations ──

  async createPlatformUser(data: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    username?: string; // kept for callers that pass email as username; ignored
    termsAcceptedAt?: string;
    termsVersion?: string;
    privacyVersion?: string;
    /** Set only when the optional marketing box was ticked. */
    marketingConsentAt?: string;
    marketingConsentSource?: string;
  }): Promise<string> {
    await this.ensureAuth();
    if (data.termsAcceptedAt || data.marketingConsentAt) await this.ensureUnmanagedAttributes('master');
    const consentAttributes: Record<string, string[]> = {
      ...(data.termsAcceptedAt
        ? {
            termsAcceptedAt: [data.termsAcceptedAt],
            termsVersion: [data.termsVersion ?? ''],
            privacyVersion: [data.privacyVersion ?? ''],
          }
        : {}),
      ...(data.marketingConsentAt
        ? {
            marketingConsentAt: [data.marketingConsentAt],
            marketingConsentSource: [data.marketingConsentSource ?? ''],
          }
        : {}),
    };

    const { id } = await this.client.users.create({
      realm: 'master',
      username: data.email,
      email: data.email,
      // Keycloak 24's User Profile requires firstName/lastName; empty values make
      // the password grant fail with "Account is not fully set up". Fall back to
      // the email local part so the account is always login-ready.
      firstName: data.firstName?.trim() || data.email.split('@')[0] || 'user',
      lastName: data.lastName?.trim() || data.email.split('@')[0] || 'user',
      enabled: true,
      emailVerified: true,
      ...(Object.keys(consentAttributes).length > 0 ? { attributes: consentAttributes } : {}),
      credentials: [
        { type: 'password', value: data.password, temporary: false },
      ],
    });

    this.logger.log(`Platform user "${data.email}" created (${id})`);
    return id;
  }

  /** Fetch a master-realm user by id (null if missing). */
  async getPlatformUserById(userId: string) {
    await this.ensureAuth();
    const u = await this.client.users.findOne({ realm: 'master', id: userId }).catch((err) => {
      rethrowIfKeycloakUnavailable(err);
      return null;
    });
    return u ?? null;
  }

  /** Delete a platform (master realm) user — used to roll back a half-finished signup. */
  async deletePlatformUser(userId: string): Promise<void> {
    await this.ensureAuth();
    await this.client.users.del({ realm: 'master', id: userId });
    this.logger.log(`Platform user "${userId}" deleted`);
  }

  async findPlatformUserByEmail(email: string) {
    await this.ensureAuth();
    const norm = (email || '').trim().toLowerCase();
    // `exact: true` on email has been observed to miss existing users in the
    // master realm (returns 0 while a broad search finds them). Fall back to a
    // non-exact search and a free-text search, matching case-insensitively.
    // This backs the signup duplicate-email guard — a miss here makes
    // users.create fail with a cryptic 409 ("Network response was not OK").
    let users = await this.client.users.find({ realm: 'master', email, exact: true });
    if (!users.length) {
      users = await this.client.users.find({ realm: 'master', email });
    }
    if (!users.length) {
      users = await this.client.users.find({ realm: 'master', search: email });
    }
    return (
      users.find((u) => (u.email || '').trim().toLowerCase() === norm) ||
      null
    );
  }

  async findPlatformUserByUsername(username: string) {
    await this.ensureAuth();
    const users = await this.client.users.find({ realm: 'master', username, exact: true });
    return users[0] || null;
  }

  async updatePlatformUserEmail(keycloakUserId: string, email: string) {
    await this.ensureAuth();
    await this.client.users.update(
      { realm: 'master', id: keycloakUserId },
      { email, emailVerified: true },
    );
    this.logger.log(`Updated email for Keycloak user ${keycloakUserId} to ${email}`);
  }

  async resetPlatformUserPassword(
    userId: string,
    newPassword: string,
    email?: string,
  ): Promise<void> {
    await this.ensureAuth();
    const resolvedId = await this.resolvePlatformUserId(userId, email);
    await this.client.users.resetPassword({
      realm: 'master',
      id: resolvedId,
      credential: { type: 'password', value: newPassword, temporary: false },
    });
    this.logger.log(`Password reset for platform user ${resolvedId}`);
  }

  async resetPlatformUserPasswordWithPolicy(
    keycloakUserId: string,
    newPassword: string,
    forceChangeOnFirstLogin: boolean,
  ): Promise<void> {
    await this.ensureAuth();
    const existing = await this.client.users.findOne({
      realm: 'master',
      id: keycloakUserId,
    });
    const attributes = {
      ...(existing?.attributes || {}),
      kb_force_password_change: [forceChangeOnFirstLogin ? 'true' : 'false'],
    };
    // Add or remove UPDATE_PASSWORD only; another pending action (a required
    // authenticator setup, for instance) must survive a password reset.
    const others = ((existing?.requiredActions as string[]) || []).filter((a) => a !== 'UPDATE_PASSWORD');
    const requiredActions = forceChangeOnFirstLogin ? [...others, 'UPDATE_PASSWORD'] : others;
    await this.client.users.update(
      { realm: 'master', id: keycloakUserId },
      { ...(existing ? KeycloakAdminService.profileFields(existing) : {}), attributes, requiredActions },
    );
    await this.client.users.resetPassword({
      realm: 'master',
      id: keycloakUserId,
      credential: {
        type: 'password',
        value: newPassword,
        temporary: false,
      },
    });
    // Clear any Keycloak brute-force lock so the new password works on the very
    // next login. Without this, prior failed attempts keep the account locked
    // at the Keycloak level and the password grant returns invalid_grant — which
    // surfaces to the user as "Email or password is incorrect" even though the
    // password is correct.
    await this.clearBruteForceLock(keycloakUserId);

    this.logger.log(
      `Password reset for platform user ${keycloakUserId} (forceChangeOnFirstLogin=${forceChangeOnFirstLogin})`,
    );
  }

  /**
   * Clear Keycloak's own brute-force detection lock for a platform user.
   * Best-effort: a no-op if brute-force is disabled or the user has no lock.
   */
  async clearBruteForceLock(keycloakUserId: string): Promise<void> {
    await this.ensureAuth();
    try {
      await this.client.attackDetection.del({ realm: 'master', id: keycloakUserId });
      this.logger.log(`Cleared Keycloak brute-force lock for ${keycloakUserId}`);
    } catch (err: any) {
      this.logger.warn(
        `Could not clear brute-force lock for ${keycloakUserId}: ${err?.message ?? err}`,
      );
    } finally {
      // Keycloak reports a locked user as disabled: the list must read it again.
      this.invalidatePlatformUserSnapshot(keycloakUserId);
    }
  }

  async getPlatformUserForcePasswordChangeByEmail(email: string): Promise<boolean> {
    await this.ensureAuth();
    const user = await this.findPlatformUserByEmail(email);
    if (!user?.id) return false;
    const fullUser = await this.client.users.findOne({ realm: 'master', id: user.id });
    return fullUser?.attributes?.kb_force_password_change?.[0] === 'true';
  }

  async clearPlatformUserForcePasswordChange(userId: string, email?: string): Promise<void> {
    await this.ensureAuth();
    const resolvedId = await this.resolvePlatformUserId(userId, email);
    const existing = await this.client.users.findOne({ realm: 'master', id: resolvedId });
    const attributes = {
      ...(existing?.attributes || {}),
      kb_force_password_change: ['false'],
    };
    // Clear the custom attribute and the UPDATE_PASSWORD action only; other
    // pending actions (a required authenticator setup) are left in place.
    const requiredActions = ((existing?.requiredActions as string[]) || []).filter(
      (a) => a !== 'UPDATE_PASSWORD',
    );
    await this.client.users.update(
      { realm: 'master', id: resolvedId },
      { ...(existing ? KeycloakAdminService.profileFields(existing) : {}), attributes, requiredActions },
    );
  }

  async getPlatformUserForcePasswordChangeById(userId: string, email?: string): Promise<boolean> {
    await this.ensureAuth();
    const resolvedId = await this.resolvePlatformUserId(userId, email);
    const user = await this.client.users.findOne({ realm: 'master', id: resolvedId });
    return user?.attributes?.kb_force_password_change?.[0] === 'true';
  }

  async getPlatformUserAuthProviderById(
    userId: string,
  ): Promise<'local' | 'google' | 'github'> {
    const methods = await this.getPlatformUserSignInMethodsById(userId);
    return methods.authProvider;
  }

  /** Federated identities + credentials of one user (sign-in helpers; the list uses readPlatformUserListSnapshot). */
  private async buildPlatformSignInMethodsFromUser(
    resolvedId: string,
    user: Record<string, unknown> | null,
    adminToken: string,
  ): Promise<PlatformSignInMethods & { hasPasswordAuth: boolean }> {
    const baseUrl = this.config.get<string>('keycloak.url');
    const headers = { Authorization: `Bearer ${adminToken}` };
    const [{ data: federatedData }, credentials] = await Promise.all([
      axios.get(`${baseUrl}/admin/realms/master/users/${resolvedId}/federated-identity`, { headers }),
      axios
        .get(`${baseUrl}/admin/realms/master/users/${resolvedId}/credentials`, { headers })
        .then((r) => r.data as unknown)
        .catch(() => undefined),
    ]);
    const providers = Array.isArray(federatedData)
      ? federatedData.map((x: any) => String(x?.identityProvider || '').toLowerCase())
      : [];

    // A failed or odd credentials read counts as having a password, as before.
    const hasPasswordAuth = Array.isArray(credentials)
      ? credentials.some((c: any) => String(c?.type || '').toLowerCase() === 'password')
      : true;

    return {
      ...platformSignInMethods(providers, user?.attributes as Record<string, string[]> | undefined),
      hasPasswordAuth,
    };
  }

  async getPlatformUserSignInMethodsById(
    userId: string,
    email?: string,
  ): Promise<{
    authProvider: 'local' | 'google' | 'github';
    signOnMethod: 'local' | 'google' | 'github';
    linkedProviders: Array<'google' | 'github'>;
    hasPasswordAuth: boolean;
  }> {
    await this.ensureAuth();
    const adminToken = await this.getAdminAccessToken();
    const resolvedId = await this.resolvePlatformUserId(userId, email);
    const user = await this.client.users.findOne({ realm: 'master', id: resolvedId });
    return this.buildPlatformSignInMethodsFromUser(
      resolvedId,
      user as Record<string, unknown> | null,
      adminToken,
    );
  }

  // ── Management user list (#383) ──
  //
  // One page of the management list used to cost Keycloak three admin reads per row (user,
  // federated identities, credentials), five at a time with no budget, and a password grant when
  // the cached admin token had run out. It now costs at most one read per row that is not cached:
  // the single-user representation already carries `federatedIdentities` and `attributes`, and the
  // credentials read only fed a field no screen shows. Reads run four at a time, each with a short
  // timeout, all of them inside one budget; nothing is read while the master admin circuit is open.
  // Rows Keycloak did not answer for come back as `null`, so the list still shows with a notice.

  static readonly USER_LIST_CONCURRENCY = 4;
  static readonly USER_LIST_CALL_TIMEOUT_MS = 2_500;
  static readonly USER_LIST_BUDGET_MS = 4_000;
  /** Short, and dropped for a user on every change made through this service. Per API pod. */
  static readonly USER_SNAPSHOT_TTL_MS = 15_000;
  private static readonly USER_SNAPSHOT_CACHE_MAX = 2_000;
  private readonly userSnapshotCache = new Map<string, { value: PlatformUserListSnapshot; at: number }>();

  /** Forget the cached list state of a platform user (after anything that changes it). */
  invalidatePlatformUserSnapshot(...userIds: Array<string | undefined | null>): void {
    for (const id of userIds) if (id) this.userSnapshotCache.delete(id);
  }

  private cachedPlatformUserSnapshot(userId: string): PlatformUserListSnapshot | null {
    const hit = this.userSnapshotCache.get(userId);
    if (!hit) return null;
    if (Date.now() - hit.at >= KeycloakAdminService.USER_SNAPSHOT_TTL_MS) {
      this.userSnapshotCache.delete(userId);
      return null;
    }
    return hit.value;
  }

  private rememberPlatformUserSnapshot(userId: string, value: PlatformUserListSnapshot): void {
    if (this.userSnapshotCache.size >= KeycloakAdminService.USER_SNAPSHOT_CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of this.userSnapshotCache) {
        if (now - v.at >= KeycloakAdminService.USER_SNAPSHOT_TTL_MS) this.userSnapshotCache.delete(k);
      }
      // Still full: drop the oldest entry (Map keeps insertion order).
      if (this.userSnapshotCache.size >= KeycloakAdminService.USER_SNAPSHOT_CACHE_MAX) {
        const oldest = this.userSnapshotCache.keys().next().value;
        if (oldest !== undefined) this.userSnapshotCache.delete(oldest);
      }
    }
    this.userSnapshotCache.set(userId, { value, at: Date.now() });
  }

  /**
   * One list row: a single user read. The platform id is the Keycloak id; only an older account
   * whose ids differ is looked up by email. `null` when the user is not in the master realm.
   */
  private async readPlatformUserListSnapshot(
    userId: string,
    email: string | undefined,
  ): Promise<PlatformUserListSnapshot | null> {
    let user = (await this.client.users.findOne({ realm: 'master', id: userId })) as
      | (Record<string, unknown> & { id?: string; enabled?: boolean })
      | undefined;
    if (!user?.id && email) {
      const byEmail = await this.findPlatformUserByEmail(email);
      if (byEmail?.id) {
        user = (await this.client.users.findOne({ realm: 'master', id: byEmail.id })) as typeof user;
      }
    }
    if (!user?.id) return null;

    // Keycloak puts the links into the single-user representation whenever the realm has an
    // identity provider. Without platform providers there is nothing to link; otherwise a
    // representation without the field is asked about once more rather than guessed.
    let identities = user.federatedIdentities as Array<{ identityProvider?: string }> | undefined;
    if (!Array.isArray(identities)) {
      identities = this.getEnabledPlatformProviders().length
        ? ((await this.client.users.listFederatedIdentities({ realm: 'master', id: user.id })) as Array<{
            identityProvider?: string;
          }>)
        : [];
    }
    const providers = identities.map((x) => String(x?.identityProvider || '').toLowerCase());
    return {
      isActive: user.enabled !== false,
      ...platformSignInMethods(providers, user.attributes as Record<string, string[]> | undefined),
    };
  }

  /**
   * List state for one page of management users, in the order asked; `null` where Keycloak gave
   * no answer in time (or does not know the user). `unavailable` counts those rows.
   */
  async getPlatformUserManagementSnapshots(
    users: Array<{ id: string; email?: string }>,
    opts: { concurrency?: number; callTimeoutMs?: number; budgetMs?: number } = {},
  ): Promise<{ snapshots: Array<PlatformUserListSnapshot | null>; unavailable: number }> {
    const snapshots: Array<PlatformUserListSnapshot | null> = users.map((u) => this.cachedPlatformUserSnapshot(u.id));
    const missing = users.map((_, i) => i).filter((i) => snapshots[i] === null);
    if (missing.length === 0) return { snapshots, unavailable: 0 };
    // An open circuit means Keycloak is already struggling: the list adds no load to it.
    if (!isKeycloakCircuitClosed('admin', MASTER_REALM)) {
      return { snapshots, unavailable: missing.length };
    }

    const concurrency = Math.max(1, Math.min(opts.concurrency ?? KeycloakAdminService.USER_LIST_CONCURRENCY, 4));
    const deadline = Date.now() + (opts.budgetMs ?? KeycloakAdminService.USER_LIST_BUDGET_MS);
    await withKeycloakCallOptions(
      { timeoutMs: opts.callTimeoutMs ?? KeycloakAdminService.USER_LIST_CALL_TIMEOUT_MS, deadline },
      async () => {
        try {
          await this.ensureAuth();
        } catch (err: any) {
          this.logger.warn(`User list: Keycloak sign-in failed, showing rows without sign-in state: ${err?.message ?? err}`);
          return;
        }
        let next = 0;
        const worker = async () => {
          while (next < missing.length) {
            if (Date.now() >= deadline || !isKeycloakCircuitClosed('admin', MASTER_REALM)) return;
            const i = missing[next++];
            try {
              const snap = await this.readPlatformUserListSnapshot(users[i].id, users[i].email);
              if (snap) {
                snapshots[i] = snap;
                this.rememberPlatformUserSnapshot(users[i].id, snap);
              }
            } catch (err: any) {
              this.logger.warn(`Could not read sign-in state of ${users[i].id}: ${err?.message ?? err}`);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
      },
    );
    return { snapshots, unavailable: snapshots.filter((s) => s === null).length };
  }

  async setPlatformUserAuthProviderOverrideById(
    userId: string,
    email: string | undefined,
    provider: 'local' | 'google' | 'github',
  ): Promise<void> {
    try {
      await this.ensureAuth();
      const resolvedId = await this.resolvePlatformUserId(userId, email);
      const existing = await this.client.users.findOne({ realm: 'master', id: resolvedId });
      const attributes = {
        ...(existing?.attributes || {}),
        kb_auth_provider_override: [provider],
      };
      await this.client.users.update(
        { realm: 'master', id: resolvedId },
        { ...(existing ? KeycloakAdminService.profileFields(existing) : {}), attributes },
      );
    } finally {
      this.invalidatePlatformUserSnapshot(userId);
    }
  }

  async getPlatformUserEnabledById(userId: string): Promise<boolean> {
    await this.ensureAuth();
    const user = await this.client.users.findOne({ realm: 'master', id: userId });
    return user?.enabled !== false;
  }

  async setPlatformUserEnabledById(userId: string, enabled: boolean): Promise<void> {
    try {
      await this.ensureAuth();
      await this.client.users.update({ realm: 'master', id: userId }, { enabled });
    } finally {
      this.invalidatePlatformUserSnapshot(userId);
    }
  }

  // ── Identity provider operations ──

  /**
   * Create or update a project's identity provider. Trust and first-login flow follow
   * identityProviderLinkPolicy (SEC-1218-8): Google/GitHub trust the address and auto-link unless
   * the project turns trust off (`opts.trustEmail: false`, kept in the provider config so the
   * social-login heal does not turn it back on); every other provider never trusts it and links
   * an existing account only after proof, whatever `opts.trustEmail` says. Afterwards the realm is brought up to date for social sign-in
   * (ensureSocialLoginProfile) — "the next time a provider is configured" is one of the moments
   * an existing realm gets healed.
   */
  async upsertIdentityProvider(
    realmName: string,
    provider: SupportedIdpProvider,
    clientId: string,
    clientSecret: string,
    redirectUri: string,
    opts: { trustEmail?: boolean } = {},
  ) {
    await this.ensureAuth();
    await this.ensureAutoLinkFlow(realmName);

    const alias = provider;
    // No fixed `prompt`/`max_age` for Google or GitHub: Keycloak only forwards the app's
    // `prompt` (signin/:provider?prompt=…) when the provider config sets none. The default the
    // config used to carry is now the default of the authorization URL.
    const map: Record<
      SupportedIdpProvider,
      { providerId: string; scope: string; extraConfig?: Record<string, string> }
    > = {
      google: { providerId: 'google', scope: 'openid email profile' },
      microsoft: { providerId: 'microsoft', scope: 'openid email profile' },
      apple: { providerId: 'apple', scope: 'openid email name' },
      github: { providerId: 'github', scope: 'user:email' },
      gitlab: { providerId: 'gitlab', scope: 'read_user openid profile email' },
      linkedin: { providerId: 'linkedin-openid', scope: 'openid profile email' },
      facebook: { providerId: 'facebook', scope: 'email public_profile' },
      twitter: { providerId: 'twitter', scope: 'users.read tweet.read offline.access' },
    };
    const resolved = map[provider];
    const baseUrl = this.config.get<string>('keycloak.url');
    const adminToken = await this.getAdminAccessToken();
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const idpBase = `${baseUrl}/admin/realms/${realmName}/identity-provider/instances`;

    // No answer is not "no provider": the stored trust-email choice must not be lost.
    const existing = await axios.get(`${idpBase}/${alias}`, { headers }).catch((err) => {
      rethrowIfKeycloakUnavailable(err);
      return null;
    });
    const previousChoice = existing?.data?.config?.[TRUST_EMAIL_CHOICE_KEY];
    // The project's own "trust off" is recorded; a provider that never trusts (SEC-1218-8) is not
    // marked, so the record keeps meaning "the project chose this".
    const choseTrustOff = opts.trustEmail !== undefined ? opts.trustEmail === false : previousChoice === 'false';
    const policy = identityProviderLinkPolicy(alias, choseTrustOff ? 'false' : undefined);

    const idpBody = {
      alias,
      providerId: resolved.providerId,
      enabled: true,
      trustEmail: policy.trustEmail,
      firstBrokerLoginFlowAlias: policy.firstBrokerLoginFlowAlias,
      config: {
        clientId,
        clientSecret,
        defaultScope: resolved.scope,
        ...(resolved.extraConfig || {}),
        ...(choseTrustOff ? { [TRUST_EMAIL_CHOICE_KEY]: 'false' } : {}),
      },
    };

    if (existing?.data) {
      await axios.put(`${idpBase}/${alias}`, idpBody, { headers });
      this.logger.log(`Updated ${provider} IdP in realm "${realmName}"`);
    } else {
      await axios.post(idpBase, idpBody, { headers });
      this.logger.log(`Created ${provider} IdP in realm "${realmName}"`);
    }

    const problems = await this.ensureSocialLoginProfile(realmName);
    if (problems.length) {
      this.logger.warn(`Social sign-in heal for "${realmName}" reported: ${problems.join('; ')}`);
    }
  }

  /**
   * Make a project realm's social sign-in finish without any Keycloak page, and repair realms
   * created before this existed. Idempotent: every step reads first and writes only what
   * differs. Best-effort per step; the problems are returned, never thrown.
   *
   * 1. User Profile: firstName/lastName not required (email is left as declared).
   * 2. VERIFY_PROFILE required action disabled.
   * 3. The built-in "first broker login" flow's Review Profile set to off (the providers that
   *    do not auto-link use that flow, CONFIRM_LINK_FLOW_ALIAS; a new address still gets its
   *    account without a page).
   * 4. Every identity provider: identityProviderLinkPolicy (Google/GitHub trust the address and
   *    auto-link unless the project turned trust off; the others never trust it and use the
   *    confirm-link flow, SEC-1218-8); Google/GitHub carry no fixed prompt/max_age. This is the
   *    per-realm function to bring an existing realm's providers in line; it is not run in bulk.
   * 5. Google: given_name/family_name attribute importers.
   *
   * Runs on realm creation, on every provider save, and from POST /projects/:id/auth/repair.
   */
  async ensureSocialLoginProfile(realmName: string): Promise<string[]> {
    const problems: string[] = [];
    const describe = (err: any) =>
      err?.response?.data?.errorMessage || err?.response?.data?.error || err?.response?.status || err?.message || String(err);
    let headers: Record<string, string>;
    let realmBase: string;
    try {
      const baseUrl = this.config.get<string>('keycloak.url');
      const adminToken = await this.getAdminAccessToken();
      headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
      realmBase = `${baseUrl}/admin/realms/${realmName}`;
    } catch (err) {
      return [`admin token: ${describe(err)}`];
    }

    // 1. Names optional.
    try {
      const { data: profile } = await axios.get(`${realmBase}/users/profile`, { headers });
      const relaxed = relaxUserProfileNames(profile);
      if (relaxed.changed) {
        await axios.put(`${realmBase}/users/profile`, relaxed.profile, { headers });
        this.logger.log(`Realm "${realmName}": firstName/lastName are optional now`);
      }
    } catch (err) {
      problems.push(`user profile: ${describe(err)}`);
    }

    // 2. No "Update account information" page.
    try {
      const { data: action } = await axios.get(
        `${realmBase}/authentication/required-actions/VERIFY_PROFILE`,
        { headers },
      );
      if (action && (action.enabled || action.defaultAction)) {
        await axios.put(
          `${realmBase}/authentication/required-actions/VERIFY_PROFILE`,
          { ...action, enabled: false, defaultAction: false },
          { headers },
        );
        this.logger.log(`Realm "${realmName}": VERIFY_PROFILE disabled`);
      }
    } catch (err: any) {
      if (err?.response?.status !== 404) problems.push(`VERIFY_PROFILE: ${describe(err)}`);
    }

    // 3. Built-in first broker login: Review Profile off.
    try {
      const flowPath = `${realmBase}/authentication/flows/${encodeURIComponent('first broker login')}/executions`;
      const { data: executions } = await axios.get(flowPath, { headers });
      const review = (executions || []).find((e: any) => e.providerId === 'idp-review-profile');
      if (review) {
        const wanted = { 'update.profile.on.first.login': 'off' };
        if (review.authenticationConfig) {
          const cfgUrl = `${realmBase}/authentication/config/${review.authenticationConfig}`;
          const { data: cfg } = await axios.get(cfgUrl, { headers });
          if (cfg?.config?.['update.profile.on.first.login'] !== 'off') {
            await axios.put(cfgUrl, { ...cfg, config: { ...(cfg?.config ?? {}), ...wanted } }, { headers });
            this.logger.log(`Realm "${realmName}": first-broker-login review profile off`);
          }
        } else {
          await axios.post(
            `${realmBase}/authentication/executions/${review.id}/config`,
            { alias: 'review-profile-off', config: wanted },
            { headers },
          );
          this.logger.log(`Realm "${realmName}": first-broker-login review profile off`);
        }
      }
    } catch (err: any) {
      if (err?.response?.status !== 404) problems.push(`first broker login: ${describe(err)}`);
    }

    // 4 + 5. Identity providers.
    let idps: any[] = [];
    try {
      const { data } = await axios.get(`${realmBase}/identity-provider/instances`, { headers });
      idps = Array.isArray(data) ? data : [];
    } catch (err) {
      problems.push(`identity providers: ${describe(err)}`);
    }
    if (idps.length > 0) {
      await this.ensureAutoLinkFlow(realmName);
      for (const listed of idps) {
        const alias = String(listed?.alias ?? '');
        if (!alias) continue;
        try {
          // The list answer may mask the secret; the single read is what we write back.
          const { data: full } = await axios.get(`${realmBase}/identity-provider/instances/${alias}`, { headers });
          const healed = healIdentityProviderRepresentation(full);
          if (healed.changed) {
            await axios.put(`${realmBase}/identity-provider/instances/${alias}`, healed.idp, { headers });
            this.logger.log(`Realm "${realmName}": identity provider "${alias}" healed`);
          }
          const wanted = socialNameMappers(alias);
          if (wanted.length) {
            const { data: mappers } = await axios.get(
              `${realmBase}/identity-provider/instances/${alias}/mappers`,
              { headers },
            );
            const present = new Set((mappers || []).map((m: any) => m.name));
            for (const mapper of wanted) {
              if (present.has(mapper.name)) continue;
              await axios.post(`${realmBase}/identity-provider/instances/${alias}/mappers`, mapper, { headers });
              this.logger.log(`Realm "${realmName}": mapper ${mapper.name} added to "${alias}"`);
            }
          }
        } catch (err) {
          problems.push(`identity provider ${alias}: ${describe(err)}`);
        }
      }
    }
    return problems;
  }

  /** Whether the realm's provider `alias` trusts the address it hands over (false when absent). */
  async identityProviderTrustsEmail(realmName: string, alias: string): Promise<boolean> {
    await this.ensureAuth();
    const idp = await this.client.identityProviders.findOne({ realm: realmName, alias }).catch(() => null);
    return !!idp?.enabled && idp?.trustEmail === true;
  }

  async deleteIdentityProvider(realmName: string, provider: SupportedIdpProvider) {
    await this.ensureAuth();
    try {
      await this.client.identityProviders.del({ realm: realmName, alias: provider });
      this.logger.log(`Deleted ${provider} identity provider from realm "${realmName}"`);
    } catch {
      // not found is fine
    }
  }

  async listIdentityProviders(realmName: string) {
    await this.ensureAuth();
    const providers = await this.client.identityProviders.find({ realm: realmName });
    return providers.map((p: any) => ({
      alias: p.alias,
      providerId: p.providerId,
      enabled: p.enabled,
      trustEmail: p.trustEmail === true,
      // What the project chose in the panel; 'default' = trust (the heal turns it on).
      trustEmailChoice: p.config?.[TRUST_EMAIL_CHOICE_KEY] === 'false' ? 'off' : 'default',
    }));
  }

  // ── Platform-realm two-factor helpers (dashboard sign-in) ──

  /** Removes one required action and leaves every other pending action alone. */
  async removeUserRequiredAction(realmName: string, userId: string, action: string): Promise<void> {
    await this.setUserRequiredAction(realmName, userId, action, false);
  }

  /** Whether `action` is pending on the user. */
  async userHasRequiredAction(realmName: string, userId: string, action: string): Promise<boolean> {
    await this.ensureAuth();
    const u = await this.client.users.findOne({ realm: realmName, id: userId });
    return ((u?.requiredActions as string[]) || []).includes(action);
  }

  /** The user's authenticator credentials (type `otp`) with their labels. */
  async getUserOtpCredentials(realmName: string, userId: string) {
    const creds = await this.getUserCredentials(realmName, userId);
    return creds.filter((c) => c.type === 'otp');
  }

  /** Keycloak username of a master-realm user, or null when the user is gone. */
  async getPlatformUsername(userId: string): Promise<string | null> {
    const u = await this.getPlatformUserById(userId);
    return (u?.username as string | undefined) ?? null;
  }

  private directGrantOtpCache: { until: number; value: boolean } | null = null;

  /**
   * Whether the master realm's direct-grant flow asks for a one-time code when
   * the user has an authenticator. Keycloak's default flow does (the
   * "Direct Grant - Conditional OTP" sub-flow); an installation that replaced
   * it with a password-only flow would let a password grant through unchecked,
   * so enrolment and the team policy are refused until the flow validates OTP.
   *
   * The flow checked is the one the dashboard's sign-in client actually runs:
   * its own direct-grant override when it has one, otherwise the realm's
   * binding. Read-only: the realm is never modified here. Cached for ten
   * minutes; a failed inspection is cached for thirty seconds and reads as
   * "no", so nothing is promised that cannot be checked.
   */
  async directGrantValidatesOtp(): Promise<boolean> {
    const now = Date.now();
    if (this.directGrantOtpCache && now < this.directGrantOtpCache.until) {
      return this.directGrantOtpCache.value;
    }
    let value = false;
    let ttl = 10 * 60 * 1000;
    try {
      await this.ensureAuth();
      const realm = await this.client.realms.findOne({ realm: 'master' });
      const flows = (await this.client.authenticationManagement.getFlows({ realm: 'master' })) || [];
      const signInClientId = this.config.get<string>('keycloak.adminClientId') || 'admin-cli';
      const [signInClient] = await this.client.clients.find({ realm: 'master', clientId: signInClientId });
      const overrideId = (signInClient?.authenticationFlowBindingOverrides as Record<string, string> | undefined)
        ?.direct_grant;
      const flow = overrideId
        ? flows.find((f: any) => f.id === overrideId)
        : flows.find((f: any) => f.alias === ((realm?.directGrantFlow as string | undefined) || 'direct grant'));
      if (flow?.alias) {
        const executions = await this.client.authenticationManagement.getExecutions({
          realm: 'master',
          flow: flow.alias,
        });
        value = KeycloakAdminService.executionsValidateOtp((executions || []) as any[]);
      }
    } catch (err: any) {
      this.logger.warn(`Could not inspect the direct-grant flow: ${err?.message ?? err}`);
      value = false;
      ttl = 30 * 1000;
    }
    this.directGrantOtpCache = { until: now + ttl, value };
    return value;
  }

  /**
   * Reads Keycloak's flattened, depth-first execution list: true when the
   * direct-grant OTP authenticator is REQUIRED and every sub-flow above it is
   * REQUIRED or CONDITIONAL (the default "Direct Grant - Conditional OTP"
   * shape). An OTP step that is disabled, alternative, or under a disabled or
   * alternative sub-flow can be skipped, so it does not count.
   */
  static executionsValidateOtp(
    executions: Array<{ providerId?: string; requirement?: string; level?: number; authenticationFlow?: boolean }>,
  ): boolean {
    const parents: Array<{ level: number; requirement: string }> = [];
    for (const e of executions) {
      const level = e.level ?? 0;
      while (parents.length && parents[parents.length - 1].level >= level) parents.pop();
      if (e.authenticationFlow) {
        parents.push({ level, requirement: String(e.requirement || '') });
        continue;
      }
      if (
        e.providerId === 'direct-grant-validate-otp' &&
        e.requirement === 'REQUIRED' &&
        parents.every((p) => p.requirement === 'REQUIRED' || p.requirement === 'CONDITIONAL')
      ) {
        return true;
      }
    }
    return false;
  }
}
