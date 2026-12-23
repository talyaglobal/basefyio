import 'reflect-metadata';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { API_KEY_SCOPE_KEY } from '../common/decorators/api-key-scope.decorator';
import { MANAGEMENT_PERMISSION_KEY } from '../common/decorators/management-permission.decorator';

/**
 * Reads the guards off every controller in the source tree, so a route cannot be added without an access decision:
 * 1. a route without any guard must be on OPEN_ROUTES (each of those was reviewed: it is public by design or checks a
 *    token, a signature or a signed state inside the handler);
 * 2. a guarded route that names a project or team in its path must take the caller (or be bound by ProjectMemberGuard
 *    or a root guard), otherwise nothing can check that the caller belongs to it;
 * 3. a dashboard route that also accepts a project key must state which key: without @ServiceKeyOnly the anon key,
 *    which ships in browsers, would reach it. ANON_ALLOWED lists the exceptions;
 * 4. a route of the root console carries a root or management guard, and the management guard is told which permission.
 */
const OPEN_ROUTES = new Set([
  // Takes a refresh token; limited per token and per address by RefreshLimitInterceptor.
  'AuthController.refresh',
  'AuthController.cliExchange',
  'AuthController.getLoginCaptcha',
  'AuthController.getOAuthProviders',
  'AuthController.getOAuthRedirect',
  'AuthController.getPublicConfig',
  'AuthController.logout',
  'AuthController.oauthCallback',
  'AuthController.resetPassword',
  'AuthController.verifyResetToken',
  'BillingController.getPlans',
  'BillingController.getRates',
  'BillingController.handlePayfyioWebhook',
  'BillingController.handleWebhook',
  'CapacityController.benchmarkResults',
  'CareersPublicController.get',
  'CareersPublicController.list',
  'CodefyioController.exchange',
  'CodefyioController.health',
  'CodefyioController.manifest',
  'ComputeWorkerHealthController.health',
  'ComputeWorkerHealthController.ready',
  'DbCertificatesPublicController.caCertificate',
  'EnterpriseInquiriesController.submit',
  'FeaturesController.all',
  'FlowWebhookController.receive',
  'FunctionsEgressReportController.report',
  'FunctionsGatewayController.invocationStatus',
  'FunctionsGatewayController.root',
  'FunctionsGatewayController.sub',
  'FunctionsIngestController.ingest',
  'HealthController.check',
  'HealthController.ready',
  'LaunchPricingController.get',
  'McpController.handle',
  'McpController.notAllowed',
  'MetricsController.scrape',
  'MigrationWorkerHealthController.health',
  'PlatformStatusController.confirmSubscription',
  'PlatformStatusController.deploys',
  'PlatformStatusController.history',
  'PlatformStatusController.publicStatus',
  'PlatformStatusController.samples',
  'PlatformStatusController.subscribe',
  'PlatformStatusController.unsubscribe',
  'ProjectMagicLinkController.confirm',
  'ProjectOAuthCallbackController.logoutCallback',
  'ProjectOAuthCallbackController.oauthCallback',
  'QuickbooksController.callback',
  'StorageV1PublicController.publicObject',
  'StorageV1PublicController.publicRender',
  'StorageV1PublicController.signedObject',
  'StorageV1PublicController.signedRender',
  'SupabaseAuthOpenController.authorize',
  'TeamIntegrationsController.buildfyioCallback',
  'TeamIntegrationsController.githubCallback',
  'TeamIntegrationsController.vercelCallback',
]);

const ANON_ALLOWED = new Set<string>([
  // Runs under the key's own database role, so row-level security applies (docs/reference/sql-api.md).
  'SqlController.execute',
  // Refuse every API key inside the handler (dashboardUser): the SQL editor's own records.
  'SqlController.cancel',
  'SqlController.history',
  'SqlController.listSaved',
  'SqlController.createSaved',
  'SqlController.updateSaved',
  'SqlController.deleteSaved',
]);

const IDENTITY_GUARDS = ['ProjectMemberGuard', 'RootRoleGuard', 'ManagementPermissionGuard'];
/** Guards that limit or gate a request without identifying who sends it. */
const NOT_ACCESS = /^(RateLimitGuard|ProjectRateLimitGuard|ContentLengthGuard|SupabaseCompatGuard|ModuleEnabledGuard|\w+EnabledGuard|CareersAcceptingGuard)$/;

/** Routes whose only guard is a limiter: sign-in, sign-up and links that carry their own token. */
const LIMITED_OPEN_ROUTES = new Set<string>([
  'AnnouncementMailController.confirmPage',
  'AnnouncementMailController.unsubscribe',
  'AnnouncementMailController.resubscribe',
  'AuthController.signup',
  'AuthController.verifySignupOtp',
  'AuthController.resendSignupOtp',
  'AuthController.login',
  'AuthController.forgotPassword',
  'AuthController.cliLogin',
  'AuthController.cliLoginState',
  'CareersPublicController.apply',
  // The app has no session yet. start stores its nonce; exchange takes a one-time code plus that nonce, as cliExchange.
  'MobileAuthController.startMobileLogin',
  'MobileAuthController.exchangeMobileCode',
  'StorageV1PublicController.signedUpload',
]);

interface Route {
  id: string;
  path: string;
  guards: string[];
  takesCaller: boolean;
  scope: unknown;
  permission: unknown;
}

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : f.endsWith('.controller.ts') ? [p] : [];
  });

function routes(): Route[] {
  const out: Route[] = [];
  for (const file of files(join(__dirname, '..'))) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    for (const C of Object.values(require(file)) as any[]) {
      if (typeof C !== 'function' || Reflect.getMetadata(PATH_METADATA, C) === undefined) continue;
      for (const name of Object.getOwnPropertyNames(C.prototype)) {
        const handler = Object.getOwnPropertyDescriptor(C.prototype, name)?.value;
        if (typeof handler !== 'function' || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        const args = Object.keys(Reflect.getMetadata(ROUTE_ARGS_METADATA, C, name) ?? {});
        const guards = [...(Reflect.getMetadata(GUARDS_METADATA, C) ?? []), ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
        out.push({
          id: `${C.name}.${name}`,
          path: [Reflect.getMetadata(PATH_METADATA, C), Reflect.getMetadata(PATH_METADATA, handler)].flat().join('/'),
          guards: guards.map((g: any) => g.name ?? g.constructor?.name),
          // `0:` is @Req(); custom decorators (@CurrentUser() and the like) carry a marker.
          takesCaller: args.some((k) => k.startsWith('0:') || k.includes('__customRouteArgs__')),
          scope: Reflect.getMetadata(API_KEY_SCOPE_KEY, handler) ?? Reflect.getMetadata(API_KEY_SCOPE_KEY, C),
          permission: Reflect.getMetadata(MANAGEMENT_PERMISSION_KEY, handler) ?? Reflect.getMetadata(MANAGEMENT_PERMISSION_KEY, C),
        });
      }
    }
  }
  return out;
}

describe('every API route has an access decision', () => {
  const all = routes();

  it('finds the controllers', () => {
    expect(all.length).toBeGreaterThan(800);
  });

  it('has no unguarded route beyond the reviewed ones', () => {
    expect(all.filter((r) => !r.guards.length && !OPEN_ROUTES.has(r.id)).map((r) => r.id)).toEqual([]);
  });

  it('has no route protected by a limiter alone beyond the reviewed ones', () => {
    const only = all.filter((r) => r.guards.length && r.guards.every((g) => NOT_ACCESS.test(g)) && !LIMITED_OPEN_ROUTES.has(r.id));
    expect(only.map((r) => r.id)).toEqual([]);
  });

  it('gives every route that names a project or team the caller to check', () => {
    const blind = all.filter(
      (r) => r.guards.length && /:(projectId|teamId|organizationId|id)\b/.test(r.path) && !r.takesCaller && !r.guards.some((g) => IDENTITY_GUARDS.includes(g)),
    );
    expect(blind.map((r) => r.id)).toEqual([]);
  });

  it('keeps the anon key out of dashboard routes', () => {
    const open = all.filter((r) => r.guards.includes('JwtOrApiKeyGuard') && r.scope === undefined && !ANON_ALLOWED.has(r.id));
    expect(open.map((r) => r.id)).toEqual([]);
  });

  it('names the permission wherever the management guard is used', () => {
    expect(all.filter((r) => r.guards.includes('ManagementPermissionGuard') && !r.permission).map((r) => r.id)).toEqual([]);
  });

  it('keeps the root console for the people who run the platform', () => {
    const console_ = all.filter((r) => /^\/?(admin|auth\/management|billing\/management|features\/management)(\/|$)/.test(r.path) && !OPEN_ROUTES.has(r.id));
    expect(console_.length).toBeGreaterThan(80);
    const loose = console_.filter((r) => !r.guards.some((g) => g === 'ManagementPermissionGuard' || /^Root\w*Guard$/.test(g)));
    expect(loose.map((r) => r.id)).toEqual([]);
  });

  it('keeps no stale entry in the lists', () => {
    const ids = new Set(all.map((r) => r.id));
    expect([...OPEN_ROUTES, ...LIMITED_OPEN_ROUTES, ...ANON_ALLOWED].filter((id) => !ids.has(id))).toEqual([]);
  });
});
