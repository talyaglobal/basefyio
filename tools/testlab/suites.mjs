/**
 * The test suites of the platform, split so that independent parts can run side by side.
 * `kind` is how the root console groups them; `parser` says how to read the counts.
 * `anyNode` keeps the current Node (the Functions specs start the router, which needs 24+); `linuxOnly` suites are
 * covered by CI: the MongoDB driver's handshake fails under jest on macOS.
 * `weight` is roughly how many CPU cores a suite keeps busy (see --cores in run.mjs).
 */
const API = 'apps/platform-api';
const SECURITY = [
  'src/common/(auth|guards|net|filters|middleware|pg)/',
  'src/modules/(auth|sql|api-tokens|network-restrictions|teams|db-certificates|admission|agent)/',
  'src/docs/',
];
const FUNCTIONS = ['src/modules/edge-functions/', 'src/modules/flows/'];
const BILLING = ['src/modules/(billing|stripe|quickbooks|entitlement)/'];
const PROJECTS = ['src/modules/projects/'];
const NAMED = [...SECURITY, ...FUNCTIONS, ...BILLING, ...PROJECTS];

const jest = (patterns, extra = []) => ({
  cwd: API,
  parser: 'jest',
  weight: 3,
  retry: true,
  cmd: ['npx', 'jest', '--no-coverage', '--forceExit', ...(extra.includes('--runInBand') ? [] : ['--maxWorkers=3']), '--json', '--outputFile={out}', ...extra, ...patterns],
});
const check = (cwd, cmd, weight = 1) => ({ cwd, cmd, parser: 'exit', weight });

export const SUITES = [
  { id: 'api-security', title: 'API: auth, guards, SQL guard, tokens', kind: 'security', ...jest(SECURITY) },
  { id: 'api-functions', title: 'API: Functions gateway, schedules, flows', kind: 'functions', anyNode: true, ...jest(FUNCTIONS) },
  { id: 'api-billing', title: 'API: billing and payments', kind: 'billing', ...jest(BILLING) },
  { id: 'api-projects', title: 'API: projects, REST, backups', kind: 'api', ...jest(PROJECTS) },
  { id: 'api-rest', title: 'API: every other module', kind: 'api', ...jest([], ['--testPathIgnorePatterns', '/node_modules/', '/dist/', ...NAMED]) },
  { id: 'db-functions', title: 'Real PostgreSQL: Functions triggers, schedules, history', kind: 'functions', needsDb: true, ...jest(['src/modules/edge-functions/.*pg\\.spec'], ['--runInBand']), weight: 1 },
  { id: 'db-secrets', title: 'Real PostgreSQL: secrets at rest', kind: 'security', needsDb: true, ...jest(['src/prisma/.*pg\\.spec'], ['--runInBand']), weight: 1 },
  { id: 'db-projects', title: 'Real PostgreSQL: database users, tables, row-level security, advisors', kind: 'security', needsDb: true, ...jest(['src/modules/(projects|advisors|sql|storage|data-engine)/.*\\.pg\\.spec', 'src/common/pg/database-unavailable.pg'], ['--runInBand']), weight: 1 },
  { id: 'db-network', title: 'Real PostgreSQL: direct connections through the network gate, TLS to the server', kind: 'security', needsDb: true, ...jest(['src/modules/network-restrictions/.*\\.pg\\.spec', 'src/common/pg/pg-ssl\\.pg'], ['--runInBand']), weight: 1 },
  { id: 'db-realtime', title: 'Real PostgreSQL: realtime log stream, simultaneous agent requests; real Redis: rate counters', kind: 'api', needsDb: true, ...jest(['src/modules/(realtime-data|agent|redis)/.*(pg|redis)\\.spec'], ['--runInBand']), weight: 1 },
  { id: 'db-migrations', title: 'Real databases: source migrations, file imports that lose their worker', kind: 'api', needsDb: true, ...jest(['src/modules/(source-migration|blueprint|data-import)/.*\\.(pg|mongo)\\.spec', 'supabase-import.(row-limits|sync.pg|names.pg|rest-pages)'], ['--runInBand']), weight: 1 },
  { id: 'db-vectors', title: 'Real MongoDB: vectors and document backups', kind: 'api', needsDb: true, linuxOnly: true, ...jest(['src/modules/(data-engine|docstore-backup)/.*mongo\\.spec'], ['--runInBand']), weight: 1 },
  { id: 'fn-runtime', title: 'Functions runtime (Deno)', kind: 'functions', cwd: 'apps/fn-runtime', parser: 'deno', weight: 1, cmd: ['deno', 'test', '-A', 'supervisor_test.ts', 'build_test.ts', 'devloop_test.ts', 'net_test.ts'] },
  { id: 'fn-router', title: 'Functions router and egress proxy', kind: 'functions', cwd: 'apps/fn-router', parser: 'node', weight: 2, cmd: ['npm', 'test'] },
  { id: 'data-engine', title: 'Data engine package', kind: 'api', cwd: 'packages/data-engine', parser: 'jest', weight: 2, cmd: ['npx', 'jest', '--maxWorkers=2', '--json', '--outputFile={out}'] },
  { id: 'dashboard-unit', title: 'Dashboard unit tests', kind: 'ui', cwd: 'apps/admin-ui', parser: 'jest', weight: 2, cmd: ['npx', 'vitest', 'run', '--reporter=json', '--outputFile={out}'] },
  { id: 'dashboard-guards', title: 'Dashboard guards (language, tours, a11y, contrast)', kind: 'ui', ...check('apps/admin-ui', ['npm', 'run', '--silent', 'prebuild']) },
  { id: 'design-lint', title: 'Design lint and token contrast', kind: 'ui', ...check('.', ['sh', '-c', 'node scripts/design-lint.mjs && node packages/ui/scripts/check-contrast.mjs && node packages/ui/scripts/build-tokens.mjs --check']) },
  { id: 'docs-content', title: 'Website docs content and live data loader', kind: 'ui', ...check('apps/website', ['sh', '-c', 'npm run --silent docs:check && npm run --silent upstream:check']) },
  { id: 'mcp-bridge', title: 'MCP bridge package', kind: 'sdk', cwd: 'packages/mcp', parser: 'node', weight: 1, cmd: ['npm', 'test'] },
  { id: 'secret-scan', title: 'Secret scan of the full history (gitleaks)', kind: 'security', ...check('.', ['gitleaks', 'git', '--no-banner', '--redact', '--exit-code', '1', '-c', '.gitleaks.toml', '.']) },
  { id: 'script-tests', title: 'Tests of the repository scripts', kind: 'api', cwd: '.', parser: 'node', weight: 1, cmd: ['node', '--test', 'scripts/check-tours.test.mjs', 'scripts/audit-check.test.mjs', 'tests/live-read-check/routes.test.mjs', 'scripts/design-lint.test.mjs', 'scripts/merge-static-history.test.mjs', 'scripts/evidence/test/redact.test.mjs', 'scripts/evidence/test/sensitive.test.mjs'] },
  { id: 'repo-checks', title: 'Scoreboard floor, brand names, e2e route list', kind: 'api', ...check('.', ['sh', '-c', 'node tools/scoreboard/full.mjs --check && npm --prefix apps/platform-api run --silent lint:rebrand && node e2e/scripts/generate-routes.mjs --check']) },
  { id: 'types-api', title: 'API types', kind: 'types', ...check(API, ['npm', 'run', '--silent', 'typecheck'], 2) },
  { id: 'types-dashboard', title: 'Dashboard types', kind: 'types', ...check('apps/admin-ui', ['npx', 'tsc', '--noEmit'], 2) },
  { id: 'types-website', title: 'Website types', kind: 'types', ...check('apps/website', ['npx', 'tsc', '--noEmit'], 2) },
];
