import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * #295 / #328 (owner decision 2026-12-03): a new project's auth.uid() returns uuid, and an
 * existing project keeps whatever it has. The bootstrap runs on every project (repair,
 * re-provision), so the uuid helper may only be created where none exists.
 */
describe('rls-bootstrap.sql auth.uid()', () => {
  const sql = readFileSync(join(__dirname, 'rls-bootstrap.sql'), 'utf8');
  const block = sql.slice(sql.indexOf('DO $auth_uid$'), sql.indexOf('END$auth_uid$'));

  it('creates a uuid helper for a new project', () => {
    expect(block).toMatch(/CREATE FUNCTION auth\.uid\(\) RETURNS uuid/);
    expect(block).not.toMatch(/RETURNS text/);
  });

  it('only when no auth.uid() exists, so an existing text helper is never replaced', () => {
    expect(block).toMatch(/IF NOT EXISTS \(\s*SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n\.oid = p\.pronamespace\s*WHERE n\.nspname = 'auth' AND p\.proname = 'uid'/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION auth\.uid/i);
    expect(sql).not.toMatch(/DROP FUNCTION[^;]*auth\.uid/i);
  });

  it('reads a sub that is not a uuid as NULL instead of failing the statement', () => {
    expect(block).toMatch(/WHEN \(auth\.jwt\(\) ->> 'sub'\) ~\* '\^\[0-9a-f\]\{8\}/);
    expect(block).toMatch(/THEN \(auth\.jwt\(\) ->> 'sub'\)::uuid/);
  });
});
