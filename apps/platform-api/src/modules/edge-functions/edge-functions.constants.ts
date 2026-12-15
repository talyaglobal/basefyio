/**
 * Functions (customer TypeScript), Stage 1: names, limits and the storage location of artefacts.
 * Plan: .claude/notes/edge-functions-plan.md, sections 3.4 to 3.6.
 */

/** Platform bucket for source archives and bundles. Listed in PLATFORM_BUCKETS, so no tenant key reaches it. */
export const FUNCTIONS_BUCKET = 'bf-platform-functions';

/** URL name of a function: /functions/v1/<slug>. */
export const FUNCTION_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** Slugs that would collide with fixed routes under /projects/:projectId/functions. */
export const RESERVED_FUNCTION_SLUGS: ReadonlySet<string> = new Set(['capability', 'secrets', 'versions', 'v1', 'usage', 'egress', 'settings']);

export const AUTH_MODES = ['key', 'user', 'public'] as const;
export type FunctionAuthMode = (typeof AUTH_MODES)[number];

export const VERSION_STATUS = {
  PENDING: 'PENDING',
  BUILDING: 'BUILDING',
  READY: 'READY',
  FAILED: 'FAILED',
} as const;

/** Hard server cap on functions per project; the plan limits (function-limits.ts, v2: 10 / 50 / 100) sit below it. */
export const MAX_FUNCTIONS_PER_PROJECT = 100;
/** Newest versions kept per function; older ones (never the active one) are removed with their artefact. */
export const KEEP_VERSIONS = 10;
/**
 * Bytes of artefacts (stored source archives plus built bundles) one project may hold, counting the
 * versions of deleted functions that could not be purged yet (R11.2).
 */
export const MAX_PROJECT_ARTEFACT_BYTES = 256 * 1024 * 1024;
/** A built bundle larger than this fails the build. */
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;
export const ARTEFACT_QUOTA_CODE = 'FUNCTIONS_STORAGE_QUOTA';

/** Upload limits (plan 3.4). */
export const ARCHIVE_LIMITS = {
  maxPackedBytes: 10 * 1024 * 1024,
  maxUnpackedBytes: 50 * 1024 * 1024,
  maxFiles: 1000,
  /** Unpacked / packed. Source code compresses about 3-10x; far beyond that is a bomb, not code. */
  maxRatio: 200,
  maxPathLength: 255,
} as const;

/** Files the archive may use as its entrypoint, first match wins. */
export const ENTRYPOINTS = ['index.ts', 'index.js', 'index.mjs', 'index.tsx', 'index.jsx'] as const;

/** Secret names: environment-variable style. */
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Prefixes the platform keeps for the variables it injects. */
export const RESERVED_SECRET_PREFIXES = ['BASEFYIO_', 'BF_', 'SUPABASE_', 'DENO_', 'NODE_', 'NPM_', 'LD_', 'DYLD_', 'RUST_', 'MALLOC_', 'GLIBC_', 'SSL_CERT_'] as const;
/**
 * Names a secret can never take: the dynamic loader, libc, TLS, proxy and process settings (security review
 * 2026-12-15, F2). The runtime refuses the same names again when it starts a function.
 */
export const RESERVED_SECRET_NAMES = new Set([
  'GCONV_PATH', 'LOCPATH', 'NLSPATH', 'HOSTALIASES', 'RES_OPTIONS', 'LOCALDOMAIN', 'TZDIR', 'TMPDIR', 'HOME', 'PATH', 'SHELL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
]);
/** True when a variable name may come from a project's secrets into a function's environment. */
export function isAllowedSecretName(name: string): boolean {
  return SECRET_NAME_RE.test(name) && !RESERVED_SECRET_PREFIXES.some((p) => name.startsWith(p)) && !RESERVED_SECRET_NAMES.has(name);
}
export const MAX_SECRETS_PER_PROJECT = 100;
export const MAX_SECRET_VALUE_BYTES = 32 * 1024;
