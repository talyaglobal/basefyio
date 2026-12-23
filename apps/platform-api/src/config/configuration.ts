import { resolveMailBaseUrl, resolveMailTransport } from '../mail-provider-env';
import { aiEnabled } from '../common/utils/ai-switch';
import { resolveMessageBusUrl, resolveRedisUrls } from './connection-urls';
import { platformPgTlsSettings } from '../common/pg/pg-ssl';

/** An optional integer env value: unset or blank means "not configured". */
const optionalInt = (value: string | undefined): number | undefined => {
  if (value == null || value.trim() === '') return undefined;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? undefined : n;
};

export default () => {
  // AI_ENABLED=false empties every hosted-model key below, so no feature can
  // reach OpenAI, Anthropic, Cohere, fal.ai, ElevenLabs or a remote Ollama.
  const AI = aiEnabled();
  const aiKey = (value: string | undefined) => (AI ? value || '' : '');
  return {
  port: parseInt(process.env.PORT || '4000', 10),
  appUrl: process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',

  quickbooks: {
    clientId: process.env.QUICKBOOKS_CLIENT_ID || '',
    clientSecret: process.env.QUICKBOOKS_CLIENT_SECRET || '',
    redirectUri: process.env.QUICKBOOKS_REDIRECT_URI || '',
    environment: process.env.QUICKBOOKS_ENVIRONMENT || 'production',
  },

  database: {
    host: process.env.POSTGRES_HOST || 'localhost',
    port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
    user: process.env.POSTGRES_USER || 'kolaybase',
    password: process.env.POSTGRES_PASSWORD || 'kolaybase_secret',
    name: process.env.POSTGRES_DB || 'kolaybase',
    /** TLS for the API's own pg connections (common/pg/pg-ssl.ts). Read here so a bad value fails the boot. */
    tlsMode: platformPgTlsSettings().mode,
  },

  keycloak: {
    url: process.env.KEYCLOAK_URL || 'http://localhost:8080',
    publicUrl: process.env.KEYCLOAK_PUBLIC_URL || process.env.KEYCLOAK_URL || 'http://localhost:8080',
    adminUser: process.env.KEYCLOAK_ADMIN_USER || 'admin',
    adminPassword: process.env.KEYCLOAK_ADMIN_PASSWORD || 'admin',
    adminClientId: process.env.KEYCLOAK_ADMIN_CLIENT_ID || 'admin-cli',
    /** Comma- or space-separated extra post-logout redirect URIs for basefyio-platform (production domains, etc.) */
    postLogoutRedirectUrisExtra: process.env.KEYCLOAK_POST_LOGOUT_REDIRECT_URIS || '',
    /**
     * Readiness URL the health check probes. Empty = `<url>/health/ready`, which is
     * where Keycloak 24 answers; from Keycloak 25 on, health lives on the management
     * port (`http://keycloak:9000/health/ready`).
     */
    healthUrl: process.env.KEYCLOAK_HEALTH_URL || '',
    /** Write the platform's SMTP settings into every realm, so Keycloak's own mail (password reset, verification) can leave. */
    realmSmtp: process.env.KEYCLOAK_REALM_SMTP === 'true',
  },

  minio: {
    endpoint: process.env.MINIO_ENDPOINT || 'localhost',
    port: parseInt(process.env.MINIO_PORT || '9000', 10),
    useSsl: process.env.MINIO_USE_SSL === 'true',
    accessKey: process.env.MINIO_ACCESS_KEY || process.env.MINIO_ROOT_USER || 'kolaybase',
    secretKey: process.env.MINIO_SECRET_KEY || process.env.MINIO_ROOT_PASSWORD || 'kolaybase_secret',
    publicEndpoint: process.env.MINIO_PUBLIC_ENDPOINT || 'localhost',
    publicPort: parseInt(process.env.MINIO_PUBLIC_PORT || process.env.MINIO_PORT || '9000', 10),
    publicSsl: process.env.MINIO_PUBLIC_SSL || 'false',
  },

  /**
   * Object storage behind the storage module. `minio` (default) keeps the
   * `MINIO_*` wiring above; `s3` points the same client at any S3-compatible
   * store (AWS S3, Cloudflare R2, Hetzner Object Storage, a remote MinIO).
   */
  storage: {
    driver: (process.env.STORAGE_DRIVER || 'minio').toLowerCase(),
    /** Prefix of every physical bucket name. Change only on a fresh install. */
    bucketPrefix: process.env.STORAGE_BUCKET_PREFIX || 'bf-',
    /**
     * Host that caches public bucket files (for example https://cdn.basefyio.com). When set, the `public-url` route
     * answers with that host's download link (which carries Cache-Control) instead of the direct object-store link.
     * Empty (default) keeps the direct link.
     */
    cdnUrl: (process.env.STORAGE_CDN_URL || '').trim().replace(/\/+$/, ''),
    s3: {
      /** URL or host[:port], e.g. https://s3.eu-central-1.amazonaws.com or fsn1.your-objectstorage.com */
      endpoint: process.env.S3_ENDPOINT || '',
      region: process.env.S3_REGION || 'us-east-1',
      accessKey: process.env.S3_ACCESS_KEY || '',
      secretKey: process.env.S3_SECRET_KEY || '',
      useSsl: process.env.S3_USE_SSL !== 'false',
      /** false = virtual-host addressing (recommended for AWS). */
      pathStyle: process.env.S3_PATH_STYLE !== 'false',
      /** Host used in public and presigned URLs when it differs from the endpoint (CDN, custom domain). */
      publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || '',
      /** Set false on stores without PutBucketPolicy (Cloudflare R2). */
      bucketPolicies: process.env.S3_BUCKET_POLICIES !== 'false',
    },
    /**
     * Project-scoped S3 access keys (feedback #225): MinIO IAM users limited to a project's
     * buckets. Off by default; only with STORAGE_DRIVER=minio.
     */
    s3Keys: {
      enabled: process.env.S3_KEYS_ENABLED === 'true',
      /** Comma-separated project ids or slugs; empty = every project once enabled. */
      projects: process.env.S3_KEYS_PROJECTS || '',
      /** Endpoint customers configure; empty = derived from MINIO_PUBLIC_*. */
      publicEndpoint: process.env.S3_KEYS_PUBLIC_ENDPOINT || '',
      /** Region the clients sign with; MinIO's default when MINIO_REGION is unset. */
      region: process.env.S3_KEYS_REGION || 'us-east-1',
      maxPerProject: parseInt(process.env.S3_KEYS_MAX_PER_PROJECT || '5', 10),
    },
    /** Single-request upload ceiling in MB; the code default is 500. */
    maxUploadMb: parseInt(process.env.STORAGE_MAX_UPLOAD_MB || '500', 10),
    /** Disk spool for uploads in flight; empty = <os tmp>/basefyio-uploads */
    uploadTmpDir: process.env.STORAGE_UPLOAD_TMP_DIR || '',
    maxConcurrentUploads: parseInt(process.env.STORAGE_MAX_CONCURRENT_UPLOADS || '8', 10),
    resumable: {
      /** Default chunk for resumable uploads in MB (clamped to 5–64). */
      chunkMb: parseInt(process.env.STORAGE_RESUMABLE_CHUNK_MB || '8', 10),
      /** Ceiling for one resumable upload in MB. */
      maxMb: parseInt(process.env.STORAGE_MAX_RESUMABLE_MB || '5120', 10),
      /** Hours before an unfinished session is aborted by the hourly sweep. */
      ttlHours: parseInt(process.env.STORAGE_RESUMABLE_TTL_HOURS || '24', 10),
      /** Count open sessions' declared bytes against the plan quota when a new one opens (off by default). */
      reserveQuota: process.env.STORAGE_RESUMABLE_RESERVE === 'true',
      /** Open resumable uploads per project; 0 = no cap (the default). */
      maxOpenPerProject: parseInt(process.env.STORAGE_RESUMABLE_MAX_OPEN || '0', 10),
    },
    transform: {
      maxDimension: parseInt(process.env.STORAGE_TRANSFORM_MAX_DIMENSION || '4096', 10),
      maxSourceMb: parseInt(process.env.STORAGE_TRANSFORM_MAX_SOURCE_MB || '25', 10),
      maxPixels: parseInt(process.env.STORAGE_TRANSFORM_MAX_PIXELS || '50000000', 10),
      maxConcurrent: parseInt(process.env.STORAGE_TRANSFORM_MAX_CONCURRENT || '4', 10),
      cacheSeconds: parseInt(process.env.STORAGE_TRANSFORM_CACHE_SECONDS || '3600', 10),
    },
  },

  pgbouncer: {
    host: process.env.PGBOUNCER_HOST || 'pgbouncer',
    port: parseInt(process.env.PGBOUNCER_PORT || '6432', 10),
    externalHost: process.env.PGBOUNCER_EXTERNAL_HOST || 'localhost',
    externalPort: parseInt(process.env.PGBOUNCER_EXTERNAL_PORT || '6432', 10),
    configDir: process.env.PGBOUNCER_CONFIG_DIR || '/etc/pgbouncer',
    /** Pooler globals written into pgbouncer.ini; the long-standing literal values stay the defaults. */
    maxClientConn: parseInt(process.env.PGBOUNCER_MAX_CLIENT_CONN || '1000', 10),
    defaultPoolSize: parseInt(process.env.PGBOUNCER_DEFAULT_POOL_SIZE || '20', 10),
    // 0: no server connection is held for an idle database. At 5, every project database kept five
    // open for ever (about 175 of the cluster's 200 slots across the active projects), and an import
    // or an MCP query was then refused with "remaining connection slots are reserved".
    minPoolSize: parseInt(process.env.PGBOUNCER_MIN_POOL_SIZE ?? '0', 10),
    reservePoolSize: parseInt(process.env.PGBOUNCER_RESERVE_POOL_SIZE || '5', 10),
    /**
     * Per-database cap (pool_size + max_db_connections) applied when neither the
     * project nor its plan sets one. Unset = no per-database cap, which is the
     * ini the pooler has always run with.
     */
    defaultMaxDbConnections: optionalInt(process.env.PGBOUNCER_DEFAULT_MAX_DB_CONNECTIONS),
    /** Upper bound for any project or plan value. */
    maxDbConnectionsCeiling: parseInt(process.env.PGBOUNCER_MAX_DB_CONNECTIONS_CEILING || '100', 10),
    /** Also cap client connections per database (PgBouncer 1.24+, verified at runtime before it is written). */
    dbClientLimits: process.env.PGBOUNCER_DB_CLIENT_LIMITS === 'true',
    /**
     * Enforce each project's network allowlist and TLS requirement at the pooler (auth_type = hba).
     * Off (the default) leaves pgbouncer.ini exactly as before. Only meaningful when the pooler sees real
     * client addresses; see docs/ops/network-restrictions.md.
     */
    networkRestrictions: process.env.PGBOUNCER_NETWORK_RESTRICTIONS === 'true',
    /** Set only once the pooler is known to see real client addresses (PROXY protocol or a direct load balancer). */
    clientAddressesVerified: process.env.PGBOUNCER_CLIENT_ADDRESSES_VERIFIED === 'true',
    /**
     * Write gate-rules.json for the database gate sidecar (pg-gate), which reads client addresses from the PROXY
     * protocol and enforces the allowlist in front of the pooler. Off by default; see docs/ops/network-restrictions.md.
     */
    gateRules: process.env.PGBOUNCER_GATE_RULES === 'true',
    /**
     * Where the pooler puts its unix socket (`unix_socket_dir`), e.g. the config volume it shares with the database
     * gate (/etc/pgbouncer), so the gate can reach it without a second TLS layer (PG_GATE_UPSTREAM_SOCKET). Unset (the
     * default) writes no line, and pgbouncer.ini is as before.
     */
    unixSocketDir: process.env.PGBOUNCER_UNIX_SOCKET_DIR || '',
    /** Source ranges that always reach every database (the API's own pooler sidecar). Comma separated. */
    platformCidrs: (process.env.PGBOUNCER_PLATFORM_CIDRS || '127.0.0.0/8,::1/128')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean),
    /**
     * server_reset_query, run in transaction mode too (server_reset_query_always).
     * `RESET ALL` stops one client's session SET (e.g. default_transaction_read_only)
     * from reaching the next client of the same pool. Unset = no reset, as before.
     */
    serverResetQuery: process.env.PGBOUNCER_SERVER_RESET_QUERY || '',
    /**
     * client_tls_sslmode: 'allow' (default, plaintext still works) or 'require'
     * (the public db.basefyio.com:6432 endpoint on Kubernetes refuses plaintext).
     */
    clientTlsMode: process.env.PGBOUNCER_CLIENT_TLS_MODE === 'require' ? 'require' : 'allow',
    /**
     * CA bundle for `server_tls_sslmode = verify-full` (every server: the shared cluster and the reserved
     * compute instances, as PgBouncer has no per-database setting). Unset (default): no server TLS lines,
     * as before, and projects on a reserved instance are left out of the pooler.
     */
    serverTlsCaFile: process.env.PGBOUNCER_SERVER_TLS_CA_FILE || '',
    /** Pods that run a pooler; a reserved instance's connections are shared between them. */
    computePoolerPods: parseInt(process.env.COMPUTE_POOLER_PODS || '4', 10),
    /**
     * Seconds between config reconciliations. 0 (default) = only at boot, as
     * before. With several API replicas, each with its own pooler (Kubernetes),
     * a project created on one replica reaches the others on the next pass.
     */
    reconcileSeconds: parseInt(process.env.PGBOUNCER_RECONCILE_SECONDS || '0', 10) || 0,
  },

  /** What a freshly provisioned project database receives besides its owner role. */
  provisioning: {
    /** Install sql/default-extensions.sql into new (non-imported) project databases. */
    defaultExtensions: process.env.PROVISION_DEFAULT_EXTENSIONS !== 'false',
    /** Create the SELECT-only companion role <dbUser>_readonly for new projects. */
    readonlyRole: process.env.PROVISION_READONLY_ROLE !== 'false',
  },

  /**
   * Public hostname/port for direct Postgres (migrations). Optional: defaults to pooler host/port.
   * Local Docker example: POSTGRES_PUBLIC_HOST=localhost POSTGRES_PUBLIC_PORT=5433 (host-mapped Postgres).
   */
  postgresPublic: {
    directHost: (process.env.POSTGRES_PUBLIC_HOST || '').trim(),
    directPort: (() => {
      const v = process.env.POSTGRES_PUBLIC_PORT;
      if (v == null || v.trim() === '') return undefined;
      const n = parseInt(v, 10);
      return Number.isNaN(n) ? undefined : n;
    })(),
  },

  /**
   * Per-project database TLS (each project its own CA and host `<projectId>.<suffix>`). Unset suffix, the
   * default, switches the whole feature off: no certificate is issued, no route answers, nothing is advertised.
   * See docs/ops/network-restrictions.md.
   */
  dbTls: {
    hostSuffix: (process.env.DB_TLS_HOST_SUFFIX || '').trim().toLowerCase().replace(/^\.+|\.+$/g, ''),
    /** Advertise the direct (unpooled) URI: only once the gate's direct listener is reachable. */
    directLive: process.env.DB_TLS_DIRECT_LIVE === 'true',
    directPort: parseInt(process.env.DB_TLS_DIRECT_PORT || '5432', 10) || 5432,
    /** Advertise the verified pooled URI: only once the pooled port goes through the gate (SNI). */
    poolerSniLive: process.env.DB_TLS_POOLER_SNI_LIVE === 'true',
    /** Projects given a certificate per backfill pass (every 10 minutes). */
    backfillBatch: Math.max(1, Math.min(200, parseInt(process.env.DB_TLS_BACKFILL_BATCH || '20', 10) || 20)),
    /** Shown to users as the project's direct connection limit; set it to the gate's PG_GATE_DIRECT_MAX_PER_PROJECT. */
    directMaxPerProject: Math.max(1, parseInt(process.env.DB_TLS_DIRECT_MAX_PER_PROJECT || '3', 10) || 3),
  },

  publicApiUrl: process.env.PUBLIC_API_URL || 'http://localhost:4000',

  /**
   * Realtime from the database log (plan .claude/notes/wal-realtime-plan.md). Server gate, one of four:
   * `off` (default) makes no replication code path reachable. See modules/realtime-data/wal.
   */
  realtimeWal: {
    mode: process.env.REALTIME_WAL_MODE || 'off',
    maxStreams: Math.max(0, Number(process.env.REALTIME_WAL_MAX_STREAMS || 4) || 0),
    slotSoftBytes: Math.max(1, Number(process.env.REALTIME_WAL_SLOT_SOFT_MB || 256)) * 1024 * 1024,
    slotHardBytes: Math.max(1, Number(process.env.REALTIME_WAL_SLOT_HARD_MB || 1024)) * 1024 * 1024,
    diskBreakerPct: Math.min(99, Math.max(1, Number(process.env.REALTIME_WAL_DISK_BREAKER_PCT || 80))),
    volumeBytes: Number(process.env.REALTIME_WAL_VOLUME_BYTES || 0) || 0,
  },

  /**
   * Functions (customer TypeScript, plan .claude/notes/edge-functions-plan.md). Server gate, one of four:
   * EDGE_FUNCTIONS_ENABLED=true is needed before any functions route answers (otherwise 404 and the dashboard
   * hides the screens). EDGE_RUNTIME_URL names the function router; empty = no runtime on this server, so a
   * deploy is stored and its build is marked FAILED ("runtime not available").
   */
  edgeFunctions: {
    enabled: process.env.EDGE_FUNCTIONS_ENABLED === 'true',
    runtimeUrl: (process.env.EDGE_RUNTIME_URL || '').trim().replace(/\/+$/, ''),
    /** HMAC key shared with the function router (apps/fn-router, FN_ROUTER_KEY). */
    routerKey: process.env.EDGE_ROUTER_KEY || '',
    /** Key that signs egress tokens (fn-egress FN_EGRESS_KEY); empty = functions get no proxy variables. */
    egressKey: process.env.EDGE_EGRESS_KEY || '',
    /** The egress proxy as the runtimes reach it, e.g. http://fn-egress:3128. */
    egressProxyUrl: (process.env.EDGE_EGRESS_PROXY_URL || '').trim().replace(/\/+$/, ''),
    /** Value of BASEFYIO_REGION inside functions. */
    region: process.env.EDGE_FUNCTIONS_REGION || 'eu-central',
    /** In-flight function calls one API replica relays at once (its own budget, apart from REST). */
    gatewayMaxInflight: Number(process.env.EDGE_GATEWAY_MAX_INFLIGHT || 200),
    /**
     * Share of the gateway's in-flight budget that Free-plan projects may hold together (pool-fill rule,
     * Stage 19): many free accounts cannot fill the pool that paid projects need. 0.05 to 1; default 0.5.
     */
    gatewayFreeShare: Number(process.env.EDGE_GATEWAY_FREE_SHARE || 0.5),
    /** Functions-enabled projects one account may hold across its Free-plan teams (pool-fill rule). */
    freeProjectsPerAccount: Number(process.env.EDGE_FREE_PROJECTS_PER_ACCOUNT || 2),
    /**
     * Stage 16: event triggers (database rows, storage objects, auth users), their delivery queue and asynchronous
     * calls (`Prefer: respond-async`). Off by default: no route, no poll of any project database, no queue work.
     */
    triggersEnabled: process.env.EDGE_FUNCTION_TRIGGERS_ENABLED === 'true',
    /**
     * Stage 17: projects may grant exact host:port pairs on the safe TCP ports (databases, caches). Off by default;
     * the egress proxy must run a build that knows TCP grants before this is turned on.
     */
    tcpEgress: process.env.EDGE_FUNCTIONS_TCP_EGRESS === 'true',
    /**
     * Stage 17: projects may turn on the direct database path (BASEFYIO_DB_URL through the pooler). Off by default;
     * needs the egress proxy's database route (FN_EGRESS_DB_UPSTREAM) and the pooler admitting it.
     */
    dbPath: process.env.EDGE_FUNCTIONS_DB_PATH === 'true',
    /** Connections the functions database role of one project may hold (role CONNECTION LIMIT); the proxy caps too. */
    dbMaxConnections: Number(process.env.EDGE_FUNCTIONS_DB_MAX_CONNECTIONS || 5),
  },

  /**
   * Per-project custom domains for the API (feedback #1). Everything is off until CUSTOM_DOMAINS_ENABLED=true:
   * GET says enabled: false, the other routes answer 404 and the dashboard hides the card. See docs/ops/custom-domains.md.
   */
  customDomains: {
    enabled: process.env.CUSTOM_DOMAINS_ENABLED === 'true',
    /**
     * Where a customer points their hostname (CNAME). Empty = the host of PUBLIC_API_URL. A DNS-only record
     * that follows the ingress load balancer (for example domains.basefyio.com) is the intended value.
     */
    cnameTarget: (process.env.CUSTOM_DOMAINS_CNAME_TARGET || '').trim().toLowerCase(),
    /**
     * Zone under which a project may take a name of its own without proving ownership (<name>.<suffix>),
     * for example basefyio.com. Empty = only the customer's own domains. Needs a wildcard DNS record.
     */
    platformSuffix: (process.env.CUSTOM_DOMAINS_PLATFORM_SUFFIX || '').trim().toLowerCase().replace(/^\.+|\.+$/g, ''),
    /** Domains the platform itself uses; no project may claim them or anything below them. Comma separated. */
    reservedZones: (process.env.CUSTOM_DOMAINS_RESERVED_ZONES || 'basefyio.com,basefyio.io,nfyio.com,kolaybase.com')
      .split(',')
      .map((z) => z.trim().toLowerCase())
      .filter(Boolean),
    maxPerProject: parseInt(process.env.CUSTOM_DOMAINS_MAX_PER_PROJECT || '5', 10),
    /** Names under the platform suffix one project may hold (no ownership proof is needed for them). */
    platformPerProject: parseInt(process.env.CUSTOM_DOMAINS_PLATFORM_PER_PROJECT || '1', 10),
    /**
     * Pilot grant: team ids (comma separated) that may add custom domains whatever their plan. Otherwise only a
     * plan whose `features` says `customDomains: true` may (default deny while the add-on has no price).
     */
    allowedTeams: (process.env.CUSTOM_DOMAINS_ALLOWED_TEAMS || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    /**
     * Domains one project may add in 24 hours (removed ones count too), so add/remove churn cannot burn the
     * shared Let's Encrypt limits. One user may add twice this many across all projects.
     */
    addsPerDay: parseInt(process.env.CUSTOM_DOMAINS_ADDS_PER_DAY || '10', 10),
    /**
     * How the Ingress and certificate are created once a domain is verified: "manual" (an operator applies the
     * manifest; the domain waits in "verified") or "kubernetes" (the API creates them through its service account).
     */
    provisioner: process.env.CUSTOM_DOMAINS_PROVISIONER === 'kubernetes' ? 'kubernetes' : 'manual',
    namespace: process.env.CUSTOM_DOMAINS_NAMESPACE || 'basefyio-app',
    /** cert-manager issuer for customer domains (HTTP-01) and for platform-suffix names (DNS-01). */
    issuerKind: process.env.CUSTOM_DOMAINS_ISSUER_KIND === 'ClusterIssuer' ? 'ClusterIssuer' : 'Issuer',
    issuerName: process.env.CUSTOM_DOMAINS_ISSUER || 'basefyio-custom-domains',
    platformIssuer: process.env.CUSTOM_DOMAINS_PLATFORM_ISSUER || 'letsencrypt-production',
    serviceName: process.env.CUSTOM_DOMAINS_SERVICE || 'api',
    servicePort: parseInt(process.env.CUSTOM_DOMAINS_SERVICE_PORT || '4000', 10),
    /** Background re-check of pending and issuing domains, seconds. 0 = only when someone presses Verify. */
    reconcileSeconds: parseInt(process.env.CUSTOM_DOMAINS_RECONCILE_SECONDS || '0', 10),
    /** Monthly price per domain in cents. 0 (the default) = not charged yet and no price shown (owner decision open). */
    priceMonthlyCents: parseInt(process.env.CUSTOM_DOMAINS_PRICE_MONTHLY_CENTS || '0', 10),
  },

  websiteUrl: process.env.WEBSITE_URL || 'http://localhost:3002',

  /**
   * Careers (modules/careers). Applications are refused until ROOT turns the `careers` feature
   * flag on; these only shape what happens to an accepted one.
   */
  careers: {
    /** Comma-separated recipients of the new-application mail (no attachment, no CV). */
    notifyEmails: process.env.CAREERS_NOTIFY_EMAILS || 'support@talyasmart.com',
    /** Days an application is kept (unsuccessful applicants, no talent-pool consent). */
    retentionDays: Math.min(3650, Math.max(1, parseInt(process.env.CAREERS_RETENTION_DAYS || '180', 10) || 180)),
    /** Days an application is kept when the applicant opted into the talent pool. */
    talentPoolDays: Math.min(3650, Math.max(1, parseInt(process.env.CAREERS_TALENT_POOL_DAYS || '730', 10) || 730)),
    /** HMAC key of the stored client-address hash; empty = derived from DB_CRED_ENC_KEY, neither = no hash stored. */
    ipHashSecret: process.env.CAREERS_IP_HASH_SECRET || '',
  },

  /** Enterprise inquiries (modules/enterprise): the website form, mailed to sales, nothing stored. */
  enterprise: {
    /** Comma-separated recipients of the inquiry mail; the request fails (502) if none of them gets it. */
    notifyEmails: process.env.ENTERPRISE_NOTIFY_EMAILS || 'support@talyasmart.com',
  },

  // State that must never be evicted — queue bookkeeping, the cron lease,
  // usage counters — lives on a `noeviction` instance when one is configured
  // (REDIS_QUEUE_URL), and on the cache instance otherwise (one Redis still
  // works). REDIS_PASSWORD / REDIS_QUEUE_PASSWORD are filled into the URLs
  // unless a URL already carries a password (see connection-urls.ts).
  redis: resolveRedisUrls(process.env),

  // The message bus (RabbitMQ behind the MessageBus port). Unset = inert: every
  // producer is a no-op that says so, every consumer stays registered but idle.
  messageBus: {
    // MESSAGE_BUS_URL is the switch; RABBITMQ_USER / RABBITMQ_PASSWORD are
    // filled in when the URL names no credentials.
    url: resolveMessageBusUrl(process.env),
    // all | none | comma-separated queue names this process consumes.
    consumers: process.env.BUS_CONSUMERS || 'all',
  },

  // The mailer speaks the Resend HTTP contract, but the provider behind it is
  // configurable: the SDK reads RESEND_BASE_URL from the environment, so
  // pointing it elsewhere is configuration rather than code. The key is read
  // from the provider-neutral name first so the fallback can be retired once
  // nothing is left on the old provider.
  resend: {
    apiKey: process.env.TSMART_SEND_API_KEY || process.env.RESEND_API_KEY || '',
    baseUrl: resolveMailBaseUrl() || 'https://api.resend.com',
    fromEmail: process.env.RESEND_FROM_EMAIL || 'basefyio <noreply@basefyio.com>',
    replyTo: process.env.RESEND_REPLY_TO || 'support@basefyio.com',
  },

  /**
   * Product news / feature announcement mail (weekly digest of the changelog).
   * OFF unless ANNOUNCEMENT_MAIL_ENABLED=true AND ANNOUNCEMENT_MAIL_MODE is
   * `preview` (one address) or `live` (customers).
   */
  announcementMail: {
    enabled: process.env.ANNOUNCEMENT_MAIL_ENABLED === 'true',
    mode: (['off', 'preview', 'live'].includes((process.env.ANNOUNCEMENT_MAIL_MODE || '').trim().toLowerCase())
      ? (process.env.ANNOUNCEMENT_MAIL_MODE || '').trim().toLowerCase()
      : 'off') as 'off' | 'preview' | 'live',
    previewTo: (process.env.ANNOUNCEMENT_MAIL_PREVIEW_TO || '').trim(),
    /** Its own sender, never the transactional one. */
    from: (process.env.ANNOUNCEMENT_MAIL_FROM || '').trim() || 'basefyio <noreply@basefyio.com>',
    maxPerRun: Math.max(1, parseInt(process.env.ANNOUNCEMENT_MAIL_MAX_PER_RUN || '200', 10) || 200),
    paceMs: Math.max(0, parseInt(process.env.ANNOUNCEMENT_MAIL_PACE_MS || '700', 10) || 0),
    lookbackDays: Math.max(1, parseInt(process.env.ANNOUNCEMENT_MAIL_LOOKBACK_DAYS || '14', 10) || 14),
    /** Comma-separated addresses or `@domain` suffixes never mailed. */
    exclude: process.env.ANNOUNCEMENT_MAIL_EXCLUDE || '',
    /** Where the changelog list is read from; empty = `${APP_URL}/api/changelog`. */
    changelogUrl: (process.env.ANNOUNCEMENT_CHANGELOG_URL || '').trim(),
    /** HMAC key of the unsubscribe links; empty = derived from DB_CRED_ENC_KEY. */
    unsubscribeSecret: process.env.ANNOUNCEMENT_UNSUBSCRIBE_SECRET || '',
  },

  /**
   * How platform mail leaves: `tsmartsend` (the tsmartsend HTTP API, selected
   * by MAIL_TRANSPORT=tsmartsend, by a TSMART_SEND_API_KEY / `ts_` key, or by
   * MAIL_TRANSPORT=resend with RESEND_BASE_URL on send.tsmart.ai), `resend`
   * (the genuine Resend API) or `smtp` (any SMTP server; the only option on a
   * host without internet access).
   */
  mail: {
    transport: resolveMailTransport(process.env),
    /**
     * tsmartsend open/click tracking of the sender domain. `off` (default):
     * the API switches both off at startup, because a tracking pixel and links
     * rewritten through send.tsmart.ai/t/c/ push transactional mail to spam
     * (#302). `keep`: leave the domain's setting alone.
     */
    tracking: (process.env.MAIL_TRACKING || 'off').trim().toLowerCase() === 'keep' ? 'keep' : 'off',
    /** Sender for SMTP; empty = RESEND_FROM_EMAIL. Same format: `Name <address>`. */
    from: process.env.MAIL_FROM || '',
    /**
     * Optional second route (MAIL_RELAY_HOST): an SMTP relay on another network for recipients the primary
     * route cannot reach. MAIL_RELAY_FOR: `microsoft` (default) | `all` | a comma list of domains / `@suffix`.
     */
    relay: {
      host: process.env.MAIL_RELAY_HOST || '',
      port: parseInt(process.env.MAIL_RELAY_PORT || '587', 10),
      user: process.env.MAIL_RELAY_USER || '',
      password: process.env.MAIL_RELAY_PASSWORD || '',
      security: (process.env.MAIL_RELAY_SECURE || 'starttls').trim().toLowerCase(),
      from: process.env.MAIL_RELAY_FROM || '',
      for: process.env.MAIL_RELAY_FOR || 'microsoft',
    },
    smtp: {
      host: process.env.SMTP_HOST || '',
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      user: process.env.SMTP_USER || '',
      password: process.env.SMTP_PASSWORD || '',
      /** `starttls` (default, upgrade on 587) | `tls` (implicit, 465) | `none` (plain, trusted networks only). */
      security: (process.env.SMTP_SECURE || 'starttls').trim().toLowerCase(),
      /** Set to "false" to accept a self-signed server certificate. */
      rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
    },
  },

  ai: {
    enabled: AI,
  },

  openai: {
    apiKey: aiKey(process.env.OPENAI_API_KEY),
  },

  /**
   * In-house marketing agency: Claude writes the copy, fal.ai renders image and
   * video, ElevenLabs voices the script, and Pubbler distributes the result.
   * Every leg is optional — the dashboard reports which ones are unconfigured
   * rather than failing the whole pipeline.
   */
  marketingAgency: {
    claude: {
      apiKey: aiKey(process.env.ANTHROPIC_API_KEY),
      model: process.env.ANTHROPIC_MODEL || 'claude-opus-5',
    },
    fal: {
      apiKey: aiKey(process.env.FAL_KEY),
      imageModel: process.env.FAL_IMAGE_MODEL || 'fal-ai/flux/dev',
      videoModel:
        process.env.FAL_VIDEO_MODEL || 'fal-ai/kling-video/v1/standard/text-to-video',
    },
    elevenlabs: {
      apiKey: aiKey(process.env.ELEVENLABS_API_KEY),
      voiceId: process.env.ELEVENLABS_VOICE_ID || '',
      model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
    },
    pubbler: {
      /** Base URL of the Pubbler instance, without the /public/v1 suffix. */
      apiUrl: process.env.PUBBLER_API_URL || '',
      apiKey: process.env.PUBBLER_API_KEY || '',
      /** Pubbler channel (integration) id posts default to — the @myfyio account. */
      defaultIntegrationId: process.env.PUBBLER_DEFAULT_INTEGRATION_ID || '',
    },
  },

  embedding: {
    /** Set to "false" to disable all embedding / vector search without removing the module. */
    enabled: AI && process.env.EMBEDDING_ENABLED !== 'false',
    /** Embedding provider for the platform store: openai (default) | ollama | cohere | openrouter | google | voyage | mistral. */
    provider: process.env.EMBEDDING_PROVIDER || 'openai',
    /** Model id at the provider. Empty = the provider's default (text-embedding-3-small for OpenAI). */
    model: process.env.EMBEDDING_MODEL || '',
    /** Custom endpoint for the platform provider (an OpenAI-compatible gateway, a remote Ollama). */
    baseUrl: process.env.EMBEDDING_BASE_URL || '',
    /** Request-side output width for models that support it (OpenAI v3, Cohere v4). Empty = model default. */
    dimensions: process.env.EMBEDDING_DIMENSIONS || '',
    /** Hard cap on daily embedding token usage to prevent runaway costs (default 1M). */
    maxDailyTokens: parseInt(process.env.EMBEDDING_MAX_DAILY_TOKENS || '1000000', 10),
    /**
     * Daily embedding tokens one project may use on the platform's provider key
     * (pgvector store/search/re-embed and Data Engine platform vectors). A
     * project on its own key is never limited. 0 or negative = unlimited.
     */
    projectMaxDailyTokens: parseInt(process.env.EMBEDDING_PROJECT_MAX_DAILY_TOKENS || '1000000', 10),
    /** Provider used when the primary fails with auth / quota / unreachable errors. Empty = no failover. */
    fallback: {
      provider: process.env.EMBEDDING_FALLBACK_PROVIDER || '',
      model: process.env.EMBEDDING_FALLBACK_MODEL || '',
      baseUrl: process.env.EMBEDDING_FALLBACK_BASE_URL || '',
      dimensions: process.env.EMBEDDING_FALLBACK_DIMENSIONS || '',
    },
    /** How long a failed primary is skipped before it is tried again. */
    failoverCooldownSec: parseInt(process.env.EMBEDDING_FAILOVER_COOLDOWN_SEC || '60', 10),
    /** Allow per-project endpoints on loopback / private / link-local hosts (self-hosters with a LAN Ollama). */
    allowPrivateBaseUrl: process.env.EMBEDDING_ALLOW_PRIVATE_BASE_URL === 'true',
    /** Largest vector store a project may re-embed in place after a model change. */
    reembedMaxRows: parseInt(process.env.EMBEDDING_REEMBED_MAX_ROWS || '200000', 10),
    /** ISO country code of the host that stores vectors and runs Ollama (e.g. DE). Empty = "not specified" in the disclosure. */
    hostRegion: process.env.PLATFORM_REGION || '',
    ollama: {
      /** Shared with the agent module; a trailing /v1 is tolerated. */
      baseUrl: aiKey(process.env.OLLAMA_BASE_URL),
      /** Optional bearer token for an Ollama behind an authenticating proxy. */
      apiKey: aiKey(process.env.OLLAMA_API_KEY),
    },
    cohere: {
      apiKey: aiKey(process.env.COHERE_API_KEY),
    },
    openrouter: {
      apiKey: aiKey(process.env.OPENROUTER_API_KEY),
    },
    google: {
      apiKey: aiKey(process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY),
    },
    voyage: {
      apiKey: aiKey(process.env.VOYAGE_API_KEY),
    },
    mistral: {
      apiKey: aiKey(process.env.MISTRAL_API_KEY),
    },
  },

  oauth: {
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    githubClientId: process.env.GITHUB_CLIENT_ID || '',
    githubClientSecret: process.env.GITHUB_CLIENT_SECRET || '',
    githubTeamsClientId: process.env.GITHUB_TEAMS_CLIENT_ID || '',
    githubTeamsClientSecret: process.env.GITHUB_TEAMS_CLIENT_SECRET || '',
    vercelClientId: process.env.VERCEL_CLIENT_ID || '',
    vercelClientSecret: process.env.VERCEL_CLIENT_SECRET || '',
  },

  /** Buildfyio integration: server config only, never taken from a request (SSRF). */
  buildfyio: {
    apiUrl: (process.env.BUILDFYIO_API_URL || 'https://api.buildfyio.com/v1').replace(/\/+$/, ''),
    appUrl: (process.env.BUILDFYIO_APP_URL || 'https://buildfyio.com').replace(/\/+$/, ''),
    /** Public OAuth client registered on Buildfyio (PKCE, no secret). Empty: "Connect with Buildfyio" is off. */
    oauthClientId: (process.env.BUILDFYIO_OAUTH_CLIENT_ID || '').trim(),
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '', // payment probe only
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  },

  /** Google Search Console + GA4 (service account JSON; grant Viewer in GSC + GA4). */
  marketing: {
    serviceAccountJson: process.env.GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON || '',
    serviceAccountJsonB64: process.env.GOOGLE_MARKETING_SA_JSON_B64 || '',
    gscSiteUrl: process.env.GOOGLE_SEARCH_CONSOLE_SITE_URL || '',
    ga4PropertyId: process.env.GOOGLE_ANALYTICS_PROPERTY_ID || '',
    /** Email to impersonate via domain-wide delegation (e.g. admin@company.com). */
    impersonateEmail: process.env.GOOGLE_MARKETING_IMPERSONATE_EMAIL || '',
    /** Optional full URL for URL Inspection when property is sc-domain:… */
    inspectUrlOverride: process.env.GOOGLE_SEARCH_CONSOLE_INSPECT_URL || '',
    /** Distribution analytics: GitHub repo traffic + npm downloads. */
    githubRepo: process.env.GITHUB_INSIGHTS_REPO || 'talyaglobal/basefyio',
    /** PAT with repo scope — required for clones/views (traffic API); stars/forks work without it. */
    githubToken: process.env.GITHUB_INSIGHTS_TOKEN || '',
    /** Comma-separated npm package names to report downloads for. */
    npmPackages: (process.env.NPM_INSIGHTS_PACKAGES || 'basefyio-cli')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },

  /** Root console → Server disk. Paths are inside the API container. */
  disk: {
    /** A path on the filesystem that carries Docker's data root; the container's own root does. */
    dataPath: process.env.DISK_PROBE_DATA_PATH || '/',
    /** An empty host directory bind-mounted read-only so the system disk can be measured. */
    systemPath: process.env.DISK_PROBE_SYSTEM_PATH || '/host/system',
    walArchivePath: process.env.POSTGRES_WAL_ARCHIVE_DIR || '/var/lib/postgresql/wal_archive',
    pitrScratchPath: '/pitr-scratch',
    warnPercent: parseInt(process.env.DISK_WARN_PERCENT || '80', 10),
    criticalPercent: parseInt(process.env.DISK_CRITICAL_PERCENT || '90', 10),
    /**
     * The host storage autopilot (scripts/storage-autopilot.py) writes its
     * status and event log here; mounted read-only. When `autopilotRequired`
     * is set, a missing or silent autopilot is itself a console alert.
     */
    autopilotDir: process.env.STORAGE_AUTOPILOT_DIR || '/host/storage-autopilot',
    autopilotRequired: process.env.STORAGE_AUTOPILOT_REQUIRED === 'true',
  },

  docker: {
    /**
     * DOCKER_HOST: where the Engine API is reached. The compose files point it
     * at the least-privilege proxy (tcp://docker-proxy:2375); empty or
     * unix:///path means a mounted socket (DOCKER_SOCKET_PATH). Every client is
     * built through common/docker/docker-connection.ts.
     */
    host: process.env.DOCKER_HOST || '',
    socketPath: process.env.DOCKER_SOCKET_PATH || '/var/run/docker.sock',
    network: process.env.DOCKER_NETWORK || 'v0-kolaybase_default',
    pgImage: process.env.DOCKER_PG_IMAGE || 'pgvector/pgvector:pg16',
    minioImage: process.env.DOCKER_MINIO_IMAGE || 'minio/minio:latest',
    /**
     * Reverse-DNS prefix for the metadata labels we attach to managed Docker
     * resources. Parameterized so a fresh self-hosted install can use its own
     * namespace; the default preserves labels on resources already created.
     */
    labelPrefix: process.env.DOCKER_LABEL_PREFIX || 'com.kolaybase',
    /**
     * Whether new projects may be placed on their own Postgres container.
     *
     * Off unless the host is explicitly declared to have room for it: a
     * reachable Docker socket says a container *can* be started, not that the
     * machine can carry another database. Turn it on per host once capacity is
     * provisioned. Projects created while it is off use the shared cluster and
     * are unaffected by it later.
     */
    dedicatedDbEnabled: process.env.DEDICATED_DB_ENABLED === 'true',
  },

  /**
   * OAuth client id of the platform (control-plane) app inside the Keycloak
   * master realm. Parameterized for self-hosting; default matches the existing
   * deployment so production keeps working unchanged.
   */
  platformKeycloakClientId: process.env.PLATFORM_KEYCLOAK_CLIENT_ID || 'kolaybase-platform',
  /**
   * `basefyio login` asks Keycloak for an offline session of its own (silent
   * prompt=none round trip) instead of reusing the dashboard session, so a
   * dashboard sign-out no longer signs the CLI out. Any failure falls back to
   * the dashboard session, as before. `CLI_OFFLINE_SESSIONS=false` turns it off.
   */
  cliOfflineSessions: process.env.CLI_OFFLINE_SESSIONS !== 'false',
  /**
   * When the silent round trip finds no Keycloak browser session (password
   * sign-in on the dashboard), /cli-authorize offers an optional password
   * confirmation for the CLI's own session. `CLI_OFFLINE_PASSWORD_CONFIRM=false`
   * skips it (the CLI then shares the dashboard session, as before).
   */
  cliOfflinePasswordConfirm: process.env.CLI_OFFLINE_PASSWORD_CONFIRM !== 'false',
  /**
   * The API surface of the basefyio mobile apps (`/api/mobile/v1`, `/api/auth/mobile/*`, see
   * modules/mobile). Off unless `MOBILE_API_ENABLED=true`: every one of its routes then answers 404.
   * `MOBILE_MIN_VERSION_IOS` / `MOBILE_MIN_VERSION_ANDROID` (x.y.z): older apps get 426 `upgrade_required`.
   */
  mobile: {
    apiEnabled: (process.env.MOBILE_API_ENABLED || '').trim().toLowerCase() === 'true',
    minVersionIos: (process.env.MOBILE_MIN_VERSION_IOS || '').trim() || '0.0.0',
    minVersionAndroid: (process.env.MOBILE_MIN_VERSION_ANDROID || '').trim() || '0.0.0',
  },
  /**
   * Social sign-in and authenticator setup first end a leftover Keycloak
   * browser session (silent prompt=none hop), so Keycloak never shows "You are
   * already authenticated as different user". `KEYCLOAK_SSO_RESET=false` turns
   * the hop off (KeycloakSsoResetService).
   */
  keycloakSsoReset: process.env.KEYCLOAK_SSO_RESET !== 'false',

  dataEngine: {
    provider: process.env.DATA_ENGINE_PROVIDER || 'disabled',
    connectionString: process.env.NOSQL_CONNSTR || '',
    username: process.env.NOSQL_USERNAME || '',
    password: process.env.NOSQL_PASSWORD || '',
    container: process.env.DATA_ENGINE_CONTAINER || 'basefyio-apps',
    namespace: process.env.DATA_ENGINE_NAMESPACE || 'projects',
    maxDocumentKb: parseInt(process.env.DATA_ENGINE_MAX_DOC_KB || '1024', 10),
    maxNestingDepth: parseInt(process.env.DATA_ENGINE_MAX_NESTING_DEPTH || '8', 10),
    maxArrayItems: parseInt(process.env.DATA_ENGINE_MAX_ARRAY_ITEMS || '1000', 10),
    // Exact vector search: most candidates one search may score, and its server-side time limit.
    vectorMaxScan: parseInt(process.env.DATA_ENGINE_VECTOR_MAX_SCAN || '10000', 10),
    vectorTimeoutMs: parseInt(process.env.DATA_ENGINE_VECTOR_TIMEOUT_MS || '5000', 10),
    // Renaming an entity re-keys its documents; not atomic on MongoDB and CouchDB, so it is off until switched on.
    entityRename: process.env.DATA_ENGINE_ENTITY_RENAME === 'on',
  },

  /**
   * Codefyio IDE marketplace adapter. Inert until configured: the authenticated
   * routes return 503 unless a Codefyio token verifier (HS256 secret or RS256
   * JWKS) is set, so shipping this never changes existing behaviour.
   */
  codefyio: {
    origin: process.env.CODEFYIO_ORIGIN || '',
    audience: process.env.CODEFYIO_AUDIENCE || 'codefyio',
    jwtSecret: process.env.CODEFYIO_JWT_SECRET || '',
    jwksUrl: process.env.CODEFYIO_JWKS_URL || '',
    sessionSecret:
      process.env.CODEFYIO_SESSION_SECRET || process.env.CODEFYIO_JWT_SECRET || '',
    sessionTtlSeconds: parseInt(process.env.CODEFYIO_SESSION_TTL || '3600', 10),
  },
};
};
