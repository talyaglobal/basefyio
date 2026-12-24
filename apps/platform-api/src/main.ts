// Must precede every other import: the mail SDK reads its API base from the
// environment once, when it is first required.
import './mail-provider-env';
// Before anything can open a PostgreSQL connection: an idle pg Pool/Client whose server restarts must
// log, not end the process (2026-12-18). See common/pg/pg-idle-error-guard.ts.
import './common/pg/install-pg-idle-error-guard';
import { installProcessErrorHandlers } from './common/process-error-handlers';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { Logger, RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { CodedValidationPipe } from './common/pipes/coded-validation.pipe';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { BigIntSerializationInterceptor } from './common/interceptors/bigint-serialization.interceptor';
import { drainState } from './common/utils/drain-state';
import { httpDrain } from './common/utils/http-drain';
import { RealtimeStreamService } from './common/realtime/realtime-stream.service';
import { RealtimeDataService } from './modules/realtime-data/realtime-data.service';
import {
  STORAGE_REQUEST_TIMEOUT_MS,
  isFormBody,
  isCsvRestInsert,
  isFunctionPathAnyForm,
  isJsonBody,
  rewriteSupabasePaths,
} from './common/middleware/supabase-paths.middleware';
import { drainBudgetMs } from './modules/edge-functions/functions-gateway.service';
import { cloudflareClientIp } from './common/middleware/cloudflare-client-ip.middleware';
import { apiCompression } from './common/middleware/compression.middleware';
import { bodyParseErrorHandler } from './common/middleware/body-parse-error.middleware';
import { CORS_EXPOSED_HEADERS } from './common/middleware/cors-exposed-headers';
import { processBootMode, type ProcessBootMode } from './boot-mode';
import { heldOffSourceWarnings } from './modules/source-migration/features';

// Every unhandled rejection and uncaught exception leaves a log line with context (common/process-error-handlers.ts).
installProcessErrorHandlers();

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  // How many proxies stand between the client and this process: Traefik is
  // one, a load balancer in front of it makes two. Express then derives
  // `req.ip` from the right-most X-Forwarded-For hop a trusted proxy did not
  // add, which is what the rate limiters, sign-in audit and realtime keys use.
  app.set('trust proxy', trustedProxyHops());
  // A host behind Cloudflare: the visitor's address instead of the edge's, before anything reads `req.ip`.
  app.use(cloudflareClientIp);

  // Security headers and CORS come first, before anything that can answer early: an
  // error raised by a body parser (malformed JSON) must still carry
  // Access-Control-Allow-Origin, or a browser reports "Failed to fetch" instead of
  // the 400 (#333).
  app.use(
    helmet({
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
      frameguard: { action: 'deny' },
      contentSecurityPolicy: false, // API doesn't serve HTML; CSP not needed
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  // gzip/br for JSON and text over 1 KB; streams and object bytes are excluded (compression.middleware.ts). After
  // helmet and before CORS so the Vary header it adds sits beside CORS's own.
  app.use(apiCompression());

  const rawOrigins =
    process.env.CORS_ORIGIN || 'http://localhost:3000,http://localhost:3002';
  const allowedOrigins = rawOrigins.split(',').map((o) => o.trim()).filter((o) => o !== '*');

  const corsOptions: CorsOptions = {
    origin: (origin, callback) => {
      // Server-to-server requests (no origin header) are always allowed.
      if (!origin) return callback(null, true);
      // Dashboard / admin-ui origins — static allowlist.
      if (allowedOrigins.includes(origin)) return callback(null, true);
      // Every other origin is allowed on purpose: a customer builds a browser
      // app against their own project, and the SDK surface (rest/v1, sql,
      // storage) is authorised by the apikey header, which an attacker page
      // cannot obtain just by being open in the same browser.
      callback(null, true);
    },
    // Not credentialed, and that is what makes reflecting every origin safe.
    // Nothing here authenticates with cookies — tokens travel in the
    // Authorization header, which a page on another origin cannot read. With
    // credentials enabled, reflecting every origin would instead let any site
    // make authenticated requests for whoever is signed in. No client sends
    // credentials: 'include', so switching this off changes nothing today and
    // stops a future cookie from silently becoming a cross-site hole.
    credentials: false,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'apikey',
      'x-project-id',
      'x-bf-project',
      'prefer',
      'x-client-info',
      'x-supabase-api-version',
      // explicit REST dialect choice (#327); a browser could not send it before
      'x-basefyio-compat',
      // postgrest-js: schema selection, ranges, retries
      'accept-profile',
      'content-profile',
      'range',
      'range-unit',
      'x-retry-count',
      // storage-js: upsert, cache hints, resumable uploads
      'x-upsert',
      'cache-control',
      'tus-resumable',
      'upload-length',
      'upload-metadata',
      'upload-offset',
      'x-signature',
      'x-metadata',
      // data engine optimistic concurrency (#173)
      'if-match',
      // REST reads: conditional GET, answered 304 when the ETag still matches (#577)
      'if-none-match',
      'if-modified-since',
      // Functions (client contract v1): region hint (accepted, ignored) and trace context
      'x-region',
      'traceparent',
      'tracestate',
      'baggage',
    ],
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  };
  // Functions (Stage 15): a browser call may carry any header the function reads, so the default preflight answer
  // allows whatever headers it asks for (still not credentialed, so no cookie ever rides along); and the preflight
  // continues to the gateway, which applies the function's own CORS options when it has any (function-invoke-options.ts).
  const functionsCorsOptions: CorsOptions = { ...corsOptions, allowedHeaders: undefined, preflightContinue: true };
  app.enableCors((req: { url?: string }, callback: (err: Error | null, options: CorsOptions) => void) =>
    callback(null, isFunctionPathAnyForm(req.url) ? functionsCorsOptions : corsOptions),
  );

  // Supabase-compatible paths (`/auth/v1/…` at the root, `/api/p/<projectId>/…`),
  // before anything reads the URL — see the middleware for the shapes.
  app.use(rewriteSupabasePaths);

  // Nest's own parsers keep req.rawBody (the app was created with rawBody: true); registering
  // express.json() here instead made Nest skip its parser, and the Stripe webhook, which verifies
  // the signature over the raw bytes, could never see a body.
  //
  // A storage upload (`POST|PUT /storage/v1/object/<bucket>/<path>`) is the file itself,
  // streamed; when the file happens to be JSON the parser would swallow it before the
  // route could stream it to the store. The `type` predicate leaves those bodies alone;
  // the object routes that do take JSON (list, sign, move, copy, upload/sign) keep it.
  app.useBodyParser('json', { limit: '10mb', type: isJsonBody });
  app.useBodyParser('urlencoded', { extended: true, limit: '10mb', type: isFormBody });
  // A CSV insert body (`POST /rest/v1/<table>`, Content-Type: text/csv, #442) as text; no other route.
  app.useBodyParser('text', { limit: '10mb', type: isCsvRestInsert });
  // A body the parsers refuse answers JSON 400/413/415 here; Nest's filters never see it.
  app.use(bodyParseErrorHandler);

  // The Codefyio marketplace adapter is served at the root `/_codefyio/*`
  // (per its spec), so it is excluded from the global `/api` prefix.
  app.setGlobalPrefix('api', {
    exclude: [{ path: '_codefyio/(.*)', method: RequestMethod.ALL }],
  });

  app.useGlobalPipes(
    new CodedValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new BigIntSerializationInterceptor());

  const config = app.get(ConfigService);
  const port = config.get<number>('PORT', 4000);

  // Stopping without dropping anyone. The signal first marks the process as
  // draining, so the readiness route says 503; then the requests in flight
  // finish (http-drain.ts); only then does Nest close the modules and the
  // server. Nest's own signal hook would close the modules first, under the
  // requests that still need them. A deadline below Docker's 30 s grace
  // period (`stop_grace_period` in both compose files) makes sure a stuck
  // stream can never turn a restart into a kill.
  const http = httpDrain(app.getHttpServer());
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      drainState.start();
      // Streams are never idle, so they would hold the server open until the
      // deadline; tell their clients to reconnect elsewhere and end them now.
      const dashboardStreams = RealtimeStreamService.closeAllForDrain();
      let customerStreams = 0;
      try {
        customerStreams = app.get(RealtimeDataService, { strict: false }).closeAllForDrain();
      } catch {
        /* module not loaded in this build */
      }
      if (dashboardStreams + customerStreams > 0) {
        console.log(`Draining: asked ${dashboardStreams + customerStreams} realtime stream(s) to reconnect`);
      }
      setTimeout(() => process.exit(0), DRAIN_DEADLINE_MS).unref();
      void http
        .drain()
        .then(() => app.close())
        .catch((err) => console.error(`Shutdown: ${err?.message ?? err}`))
        .finally(() => process.exit(0));
    });
  }

  // A migration source switched on in production without the migration worker stays off (features.ts): say so once.
  for (const warning of heldOffSourceWarnings()) new Logger('MigrationSources').warn(warning);

  await app.listen(port);

  // Longer than the proxy's idle timeout, so the proxy is never the one to
  // see a connection the API closed first (a race that surfaces as random
  // 502s under load).
  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // How long a client may take to send a whole request. Node applies one value
  // to every request, and a storage upload of a few hundred megabytes over a
  // slow link takes far longer than the two minutes everything else should. So
  // the server allows an upload's worth, and every request that is not one gets
  // the old bound back from rewriteSupabasePaths: it must arrive within two
  // minutes, while its response may still take as long as it needs.
  server.requestTimeout = STORAGE_REQUEST_TIMEOUT_MS;

  console.log(`Platform API running on http://localhost:${port}`);
}

/**
 * Below Docker's 30 s grace period, with room for the exit itself. SHUTDOWN_DRAIN_MS raises it where the platform
 * gives a longer termination window (Kubernetes: 175 s with terminationGracePeriodSeconds 190 including the 10 s
 * preStop), so a release does not cut function calls and streams of up to 150 s (Stage 13). The process still exits as
 * soon as nothing is in flight.
 */
const DRAIN_DEADLINE_MS = drainBudgetMs();

function trustedProxyHops(): number {
  const n = Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? '1', 10);
  return Number.isFinite(n) && n >= 0 ? n : 1;
}

// One image, several roles (boot-mode.ts decides). The workers load none of the API. A role that cannot be
// decided (an invalid MIGRATION_WORKER value, or two workers asked for in one process) stops the process here.
let role: ProcessBootMode;
try {
  role = processBootMode();
} catch (err) {
  console.error(`Refusing to start: ${(err as Error).message}`);
  process.exit(1);
}
if (role === 'compute-worker') {
  import('./compute-worker.main')
    .then((m) => m.bootstrapComputeWorker())
    .catch((err) => {
      console.error('Compute worker failed to start', err);
      process.exit(1);
    });
} else if (role === 'migration-worker') {
  import('./modules/source-migration/worker/worker-bootstrap')
    .then((m) => m.bootstrapMigrationWorker())
    .catch((err) => {
      console.error('Migration worker failed to start', err);
      process.exit(1);
    });
} else {
  bootstrap();
}
