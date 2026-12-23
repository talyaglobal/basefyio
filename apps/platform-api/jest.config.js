/** Jest config for platform-api unit tests. */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        // esModuleInterop is on here but off in tsconfig.json, so specs may
        // write `import request from 'supertest'` and get the interop helper
        // at run time. The cost is that `import * as Docker from 'dockerode'`
        // — valid in the build, and used by the infrastructure service — is
        // then seen as non-constructable, which failed any spec that reached
        // that import chain before it ran a single assertion. The two
        // diagnostics below are exactly that mismatch and nothing else;
        // `tsc --noEmit` against tsconfig.json still type-checks the real
        // build, so nothing goes unchecked.
        tsconfig: { strictNullChecks: true, esModuleInterop: true },
        // No type-checking inside jest: it made the suite run 25x slower (ts-jest builds a full
        // TypeScript program per worker; 429 suites took 50 minutes in CI, 22 seconds without).
        // Types, specs included, are checked by `npm run typecheck` (tsc --noEmit over src/**/*),
        // which CI runs as its own step before the tests.
        isolatedModules: true,
        diagnostics: false,
      },
    ],
  },
  // The Keycloak admin client is ESM-only, so requiring it under ts-jest
  // throws before a single assertion runs — and it is imported, directly or
  // through a service, by a large part of the codebase. Unit tests inject
  // their own Keycloak double; this maps the package to an inert stub so the
  // import resolves. See test/keycloak-admin-client.stub.js.
  moduleNameMapper: {
    '^@keycloak/keycloak-admin-client$': '<rootDir>/../test/keycloak-admin-client.stub.js',
  },
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/../test/listen-on-loopback.js'],
  // Jest's default is one worker per CPU core minus one. On a 16-core laptop that is 15 node processes, each
  // holding a ts-jest compiler, which freezes the machine while the suite runs. Two workers keep it usable;
  // CI also uses two (see workerIdleMemoryLimit). Override with JEST_WORKERS=<n> or --maxWorkers.
  maxWorkers: process.env.JEST_WORKERS || 2,
  // With 300+ suites the heap of one worker only ever grows, and CI (two cores, so one worker) ran it all in a
  // single process: marketing-insights.service.spec.ts, a 15-line test that happens to run late, died with
  // "heap out of memory" on three separate runs although every test passed. A worker that holds more than this
  // when it is idle is replaced by a fresh one. It only applies when jest uses child workers, so CI keeps two.
  workerIdleMemoryLimit: '1200MB',
};
