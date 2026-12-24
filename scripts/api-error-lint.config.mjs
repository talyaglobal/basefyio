// Settings of scripts/api-error-lint.mjs. Docs: docs/ops/i18n-guards.md, "Error codes".

export const SOURCE = 'apps/platform-api/src';
export const CATALOGS = ['apps/admin-ui/messages/en/errors.json', 'apps/admin-ui/messages/en/serverErrors.json'];
export const BASELINE_FILE = 'scripts/api-error-lint.baseline.json';
export const TEST_FILE = /\.(spec|test|e2e-spec)\.ts$|\.d\.ts$/;

/** Codes whose dashboard sentence says the same in other words, each with the reason. */
export const REWORDED = {
  IMPORT_SOURCE_GONE: 'the server names a route; a person uploads the files again',
};
