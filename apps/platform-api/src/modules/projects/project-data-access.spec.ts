import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DEFAULT_DATA_ACCESS,
  PRIVILEGES_OUTSIDE_RLS,
  RLS_ON_NEW_TABLES_TRIGGER,
  SAFE_NEW_PROJECT_DATA_ACCESS,
  dataAccessOf,
  newProjectDataAccess,
  renderDataAccessSql,
  renderDefaultGrantsSql,
  renderRlsBootstrap,
  renderTightenGrantsSql,
  safeDataAccessDefaultsEnabled,
  withDataAccessDefaults,
} from './project-data-access';

const TEMPLATE = readFileSync(join(__dirname, 'sql', 'rls-bootstrap.sql'), 'utf8');
const OWNER = 'kb_user_abc123';
const TABLE_PRIVS = 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER';

const norm = (sql: string) => sql.replace(/\s+/g, ' ');

describe('data access defaults', () => {
  it('are what every project had before the setting existed', () => {
    expect(DEFAULT_DATA_ACCESS).toEqual({ dataApi: true, autoGrantNewTables: true, rlsOnNewTables: false });
    expect(withDataAccessDefaults()).toEqual(DEFAULT_DATA_ACCESS);
    expect(withDataAccessDefaults({ rlsOnNewTables: true })).toEqual({ ...DEFAULT_DATA_ACCESS, rlsOnNewTables: true });
  });

  it('read a row with missing columns as the defaults', () => {
    expect(dataAccessOf({})).toEqual(DEFAULT_DATA_ACCESS);
    expect(dataAccessOf({ dataApiEnabled: false, autoGrantNewTables: null })).toEqual({
      ...DEFAULT_DATA_ACCESS,
      dataApi: false,
    });
  });
});

describe('renderRlsBootstrap', () => {
  it('with the defaults grants new and existing tables to anon and authenticated, as before', () => {
    const sql = norm(renderRlsBootstrap(TEMPLATE, OWNER, DEFAULT_DATA_ACCESS));
    expect(sql).toContain(`FOR ROLE "${OWNER}" IN SCHEMA public GRANT SELECT ON TABLES TO anon;`);
    expect(sql).toContain(`FOR ROLE "${OWNER}" IN SCHEMA public GRANT ${TABLE_PRIVS} ON TABLES TO authenticated;`);
    expect(sql).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;');
    expect(sql).toContain('ON ALL TABLES IN SCHEMA public TO authenticated;');
    expect(sql).not.toContain(`REVOKE ${TABLE_PRIVS}`);
    expect(sql).not.toContain('CREATE EVENT TRIGGER');
  });

  it('leaves no placeholder or section marker behind', () => {
    for (const flags of [DEFAULT_DATA_ACCESS, { dataApi: true, autoGrantNewTables: false, rlsOnNewTables: true }]) {
      const sql = renderRlsBootstrap(TEMPLATE, OWNER, flags);
      expect(sql).not.toMatch(/%BF_/);
      expect(sql).not.toMatch(/\{\{[#/]autoGrant\}\}/);
    }
  });

  it('without automatic grants skips anon/authenticated grants but keeps service_role', () => {
    const sql = norm(renderRlsBootstrap(TEMPLATE, OWNER, { ...DEFAULT_DATA_ACCESS, autoGrantNewTables: false }));
    expect(sql).not.toContain('GRANT SELECT ON TABLES TO anon;');
    expect(sql).not.toContain('GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;');
    expect(sql).not.toMatch(/ON ALL TABLES IN SCHEMA public TO authenticated/);
    expect(sql).toContain(`REVOKE ${TABLE_PRIVS} ON TABLES FROM anon, authenticated;`);
    expect(sql).toContain('ON TABLES TO service_role;');
    expect(sql).toContain('ON ALL TABLES IN SCHEMA public TO service_role;');
  });

  it('installs the RLS event trigger only when asked, and drops it otherwise', () => {
    const on = renderRlsBootstrap(TEMPLATE, OWNER, { ...DEFAULT_DATA_ACCESS, rlsOnNewTables: true });
    expect(on).toContain(`CREATE EVENT TRIGGER ${RLS_ON_NEW_TABLES_TRIGGER} ON ddl_command_end`);
    expect(on).toContain('ENABLE ROW LEVEL SECURITY');
    expect(on).toContain('SECURITY DEFINER');
    expect(norm(on)).toContain(`FROM PUBLIC, anon, authenticated, service_role, "${OWNER}";`);
    const off = renderRlsBootstrap(TEMPLATE, OWNER, DEFAULT_DATA_ACCESS);
    expect(off).toContain(`DROP EVENT TRIGGER ${RLS_ON_NEW_TABLES_TRIGGER};`);
  });

  it('refuses an owner that is not a plain identifier', () => {
    expect(() => renderRlsBootstrap(TEMPLATE, 'x"; DROP', DEFAULT_DATA_ACCESS)).toThrow();
    expect(() => renderDataAccessSql('Bad-Owner', DEFAULT_DATA_ACCESS)).toThrow();
  });

  it('refuses a template without the data access placeholder', () => {
    expect(() => renderRlsBootstrap('SELECT 1;', OWNER, DEFAULT_DATA_ACCESS)).toThrow(/placeholder/);
  });

  it('with reduced grants gives authenticated only SELECT, INSERT, UPDATE, DELETE, new and existing tables (#315)', () => {
    const sql = norm(renderRlsBootstrap(TEMPLATE, OWNER, DEFAULT_DATA_ACCESS, { reducedGrants: true }));
    expect(sql).toContain(`FOR ROLE "${OWNER}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;`);
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;');
    expect(sql).not.toContain(`GRANT ${TABLE_PRIVS} ON TABLES TO authenticated;`);
    expect(sql).not.toContain(`GRANT ${TABLE_PRIVS} ON ALL TABLES IN SCHEMA public TO authenticated;`);
    // service_role keeps every privilege.
    expect(sql).toContain(`GRANT ${TABLE_PRIVS} ON ALL TABLES IN SCHEMA public TO service_role;`);
  });
});

describe('SAFE_DATA_ACCESS_DEFAULTS switch (#315)', () => {
  it('is off unless set, so new projects keep the old defaults', () => {
    expect(safeDataAccessDefaultsEnabled({})).toBe(false);
    expect(safeDataAccessDefaultsEnabled({ SAFE_DATA_ACCESS_DEFAULTS: 'off' })).toBe(false);
    expect(safeDataAccessDefaultsEnabled({ SAFE_DATA_ACCESS_DEFAULTS: 'on' })).toBe(true);
    expect(newProjectDataAccess(undefined, false)).toEqual(DEFAULT_DATA_ACCESS);
  });

  it('when on, new projects start with RLS on new tables and no automatic grants; a request may still choose', () => {
    expect(newProjectDataAccess(undefined, true)).toEqual(SAFE_NEW_PROJECT_DATA_ACCESS);
    expect(SAFE_NEW_PROJECT_DATA_ACCESS).toEqual({ dataApi: true, autoGrantNewTables: false, rlsOnNewTables: true });
    expect(newProjectDataAccess({ autoGrantNewTables: true }, true)).toEqual({ ...SAFE_NEW_PROJECT_DATA_ACCESS, autoGrantNewTables: true });
  });
});

describe('renderTightenGrantsSql (#315)', () => {
  it('takes only the privileges RLS does not govern from anon and authenticated, existing and future tables', () => {
    const sql = norm(renderTightenGrantsSql(OWNER));
    expect(sql).toContain(`REVOKE ${PRIVILEGES_OUTSIDE_RLS} ON ALL TABLES IN SCHEMA public FROM anon, authenticated;`);
    expect(sql).toContain(`FOR ROLE "${OWNER}" IN SCHEMA public REVOKE ${PRIVILEGES_OUTSIDE_RLS} ON TABLES FROM anon, authenticated;`);
    expect(sql).not.toMatch(/REVOKE SELECT|service_role/);
    expect(() => renderTightenGrantsSql('Bad-Owner')).toThrow();
  });
});

describe('renderDefaultGrantsSql (#318)', () => {
  it('is the default privileges part of renderDataAccessSql, without the event trigger', () => {
    const on = renderDefaultGrantsSql('kb_abc', true);
    expect(on).toMatch(/GRANT SELECT ON TABLES TO anon;/);
    expect(on).not.toMatch(/EVENT TRIGGER/);
    expect(renderDataAccessSql('kb_abc', { dataApi: true, autoGrantNewTables: true, rlsOnNewTables: false })).toContain(on);
    const off = renderDefaultGrantsSql('kb_abc', false);
    expect(off).toMatch(/REVOKE .* ON TABLES FROM anon, authenticated;/);
    expect(off).not.toMatch(/\bGRANT SELECT ON TABLES TO anon/);
  });
});
