import { hits, cite, exists, fileHas, yes, no, part, realClient } from './lib.mjs';

/**
 * Probes for the checks the 111-check tool never covered (the 139-check rubric
 * adds GraphQL, Cron, Vault, passkeys and more). A probe returns a verdict, or
 * null when the tree cannot answer, and full.mjs then carries the workbook's
 * hand verdict and says so. Patterns name a capability (an extension call, a
 * service, a route), never an English word.
 */
const API = ['apps/platform-api/src'];
const found = (re, roots = API, exts) => {
  const h = hits(re, roots, exts);
  return { n: h.length, where: cite(h) };
};
const yesIf = (f, miss) => (f.n ? yes(f.where) : no(miss));

export const EXTRA = {
  'slow queries are surfaced from pg_stat_statements': () => {
    const svc = exists('apps/platform-api/src/modules/advisors/slow-queries.service.ts');
    const pre = fileHas('docker-compose.prod.yml', /shared_preload_libraries=pg_stat_statements/);
    if (svc && pre) return yes('apps/platform-api/src/modules/advisors/slow-queries.service.ts, docker-compose.prod.yml (preloaded)');
    if (svc) return part(0.5, 'service exists but the server does not preload the library');
    return no('nothing reads pg_stat_statements');
  },
  'advisors flag missing policies and unindexed keys': () => {
    const rls = found(/id: 'rls_disabled'/);
    const fk = found(/id: 'unindexed_foreign_key'/);
    return rls.n && fk.n ? yes(`${rls.where}, ${fk.where}`) : no('advisors do not read the schema');
  },
  'an AI assistant that writes SQL against the schema': () => {
    const f = found(/class AiSchemaService/, ['apps/platform-api/src/modules/ai']);
    return f.n ? yes(f.where) : part(0.6, 'the assistant is given table names, not columns');
  },
  'sign-in is protected by CAPTCHA and rate limits': () => {
    const lim = found(/lockout|failureFactor|bruteForce/i, ['apps/platform-api/src/modules/auth', 'apps/platform-api/src/modules/projects']);
    const cap = found(/captchaToken|captcha_token/, ['apps/platform-api/src/modules/projects']);
    if (cap.n && lim.n) return yes(`${cap.where}; limits ${lim.where}`);
    return lim.n ? part(0.5, `limits ${lim.where}; no CAPTCHA on project sign-in`) : null;
  },
  'passkeys (WebAuthn)': () => {
    const f = found(/webauthn-register-passwordless|webAuthnPolicyPasswordless/i);
    return f.n ? yes(f.where) : no('no project user can sign in with a passkey');
  },
  'a GraphQL endpoint over the same tables': () =>
    yesIf(found(/graphql\.resolve|pg_graphql/), 'graphql_public exists only for imported Supabase grants'),
  'scheduled jobs inside the project database': () =>
    yesIf(found(/cron\.schedule|pg_cron/), 'no per-project scheduled jobs'),
  'a secrets vault usable from SQL': () =>
    yesIf(found(/vault\.create_secret|CREATE EXTENSION[^;]*supabase_vault/i), 'OpenBao holds platform secrets only'),
  'row changes can call an HTTP endpoint': () =>
    yesIf(found(/net\.http_post|CREATE EXTENSION[^;]*pg_net/i), 'no trigger can make an HTTP call'),
  'durable message queues per project': () =>
    yesIf(found(/pgmq\.create|CREATE EXTENSION[^;]*pgmq/i), 'queues are internal to the platform'),
  'external data sources can be queried as tables': () =>
    yesIf(found(/CREATE (SERVER|FOREIGN DATA WRAPPER)|postgres_fdw/i, ['apps/platform-api/src/modules/projects']), 'foreign data wrappers are denied outright'),
  'the panel supports enterprise single sign-on': () =>
    yesIf(found(/saml/i, ['apps/platform-api/src/modules/auth']), 'panel sign-in is local, Google or GitHub'),
  'network access to the database can be restricted': () =>
    yesIf(found(/ipAllowlist|ip_allowlist|allowedCidrs/), 'no IP allowlist'),
  'tokens from another identity provider are accepted': () =>
    yesIf(found(/trustedIssuer|thirdPartyAuth|externalJwks/), 'only the project\'s own realm is trusted'),
  'secrets are injected into customer code': () => (exists('apps/platform-api/src/modules/functions') ? null : no('there is no customer code')),
  'long-running services alongside the database': () => null,
  'a C# or Go client': () => {
    const go = realClient('packages/sdk-go', { manifests: ['go.mod'], exts: ['.go', '.mod'], testRe: /_test\.go$/ });
    const cs = realClient('packages/sdk-csharp', { manifests: ['*.csproj'], exts: ['.cs', '.csproj'], testRe: /Tests?\.cs$|\/tests\// });
    const hit = [go, cs].find((c) => c && c.ok);
    if (hit) return yes(hit.evidence);
    const present = [go, cs].find(Boolean);
    return present ? no(present.evidence) : no('missing');
  },
  'a custom domain per project': () =>
    yesIf(found(/customDomain/, ['apps/platform-api/prisma', 'apps/platform-api/src/modules/projects']), 'only the platform-assigned hostname'),
  'changes stream to a warehouse': () =>
    yesIf(found(/bigquery|clickhouse/i, API, ['.ts']), 'not supported'),
  'an MCP server lets agents operate a project': () =>
    exists('apps/platform-api/src/modules/mcp/mcp.controller.ts') ? yes('apps/platform-api/src/modules/mcp/mcp.controller.ts') : no('missing'),
  'tokens can be published as JWKS and signed asymmetrically': () => {
    const f = found(/jwks/i, ['apps/platform-api/src/common/guards']);
    return f.n ? yes(f.where) : no('HS256 only');
  },
};
