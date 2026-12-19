import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildExportDumpArgs,
  buildRestorePsqlArgs,
  dumpCarriesAcl,
  relationsInDump,
  renderDropExtraRelationsSql,
  renderRestorePreamble,
  rewriteDumpAcl,
  extensionsInDump,
  scanDumpFile,
  writeRestoreScript,
} from './archive-restore-sql';

const DUMP = `--
-- Name: t_after; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.t_after (
    id integer NOT NULL
);

CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
GRANT SELECT ON TABLE public.t_after TO evil_role;
END $$;

CREATE TABLE public."Order Items" (x int);
CREATE VIEW public.v AS SELECT 1;
CREATE SEQUENCE public.s;

--
-- Name: TABLE pub; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.pub TO anon;
GRANT ALL ON TABLE public.pub TO kb_src;
GRANT SELECT ON TABLE public.pub TO kb_src_readonly;
GRANT ALL ON TABLE public.pub TO service_role;
GRANT SELECT ON TABLE public.pub TO kb_other_tenant;
REVOKE ALL ON TABLE public.pub FROM PUBLIC;
GRANT SELECT(id) ON TABLE public.pub TO authenticated WITH GRANT OPTION;

--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: kb_src
--

ALTER DEFAULT PRIVILEGES FOR ROLE kb_src IN SCHEMA public GRANT SELECT ON TABLES TO anon;
`;

describe('archive restore SQL (#318, #299)', () => {
  it('the export dump keeps privileges (no --no-acl) and never carries owners', () => {
    const args = buildExportDumpArgs({ host: 'h', port: 5432, user: 'admin' }, 'db_x', '/tmp/out.sql');
    expect(args).not.toContain('--no-acl');
    expect(args).not.toContain('--no-privileges');
    expect(args).toEqual(expect.arrayContaining(['--no-owner', '--clean', '--if-exists', '--no-subscriptions']));
    expect(args.join(' ')).not.toMatch(/password/i);
  });

  it('the restore runs psql without a password on the command line and keeps going past refused statements', () => {
    const args = buildRestorePsqlArgs({ host: 'h', port: 6543, user: 'kb_tgt', dbName: 'db_t' }, '/x/restore.sql');
    expect(args).toEqual([
      '-X', '--host', 'h', '--port', '6543', '--username', 'kb_tgt', '--dbname', 'db_t',
      '--no-password', '-v', 'ON_ERROR_STOP=0', '--file', '/x/restore.sql',
    ]);
  });

  it('maps the source roles onto the target project and keeps the API roles', () => {
    const { sql, stats } = rewriteDumpAcl(DUMP, { sourceOwner: 'kb_src', targetOwner: 'kb_tgt' });
    expect(sql).toContain('GRANT SELECT ON TABLE public.pub TO "anon";');
    expect(sql).toContain('GRANT ALL ON TABLE public.pub TO "kb_tgt";');
    expect(sql).toContain('GRANT SELECT ON TABLE public.pub TO "kb_tgt_readonly";');
    expect(sql).toContain('GRANT ALL ON TABLE public.pub TO "service_role";');
    expect(sql).toContain('REVOKE ALL ON TABLE public.pub FROM PUBLIC;');
    expect(sql).toContain('GRANT SELECT(id) ON TABLE public.pub TO "authenticated" WITH GRANT OPTION;');
    expect(stats.kept).toBe(6);
  });

  it('never grants a role outside the project', () => {
    const { sql, stats } = rewriteDumpAcl(DUMP, { sourceOwner: 'kb_src', targetOwner: 'kb_tgt' });
    expect(sql).toMatch(/^-- \[basefyio restore: role outside this project\] GRANT SELECT ON TABLE public\.pub TO kb_other_tenant;$/m);
    expect(stats.dropped).toBe(1);
    // An unknown source owner is not mapped: its grants are dropped, not given to anyone.
    const unmapped = rewriteDumpAcl(DUMP, { sourceOwner: null, targetOwner: 'kb_tgt' });
    expect(unmapped.sql).not.toMatch(/^GRANT .* TO "?kb_src"?;$/m);
  });

  it('leaves function bodies alone and leaves default privileges to Settings → Data access', () => {
    const { sql, stats } = rewriteDumpAcl(DUMP, { sourceOwner: 'kb_src', targetOwner: 'kb_tgt' });
    expect(sql).toContain('GRANT SELECT ON TABLE public.t_after TO evil_role;\nEND $$;');
    expect(sql).toMatch(/^-- \[basefyio restore: default privileges .*\] ALTER DEFAULT PRIVILEGES FOR ROLE kb_src/m);
    expect(stats.defaultAclSkipped).toBe(1);
  });

  it('the restore drill can strip every privilege statement', () => {
    const { sql } = rewriteDumpAcl(DUMP, { targetOwner: '', stripAll: true });
    expect(sql).not.toMatch(/^GRANT .* TO (anon|kb_src|service_role|kb_other_tenant|authenticated)/m);
    expect(sql).not.toMatch(/^REVOKE /m);
  });

  it('rejects an unsafe target owner', () => {
    expect(() => rewriteDumpAcl(DUMP, { targetOwner: 'x"; DROP' })).toThrow(/Invalid/);
    expect(() => renderRestorePreamble('x"y')).toThrow(/Invalid/);
  });

  it('knows whether an archive carries privileges', () => {
    expect(dumpCarriesAcl({ databaseAcl: true })).toBe(true);
    expect(dumpCarriesAcl({}, false)).toBe(false);
    expect(dumpCarriesAcl(null, true)).toBe(true);
  });

  it('a restore with privileges takes the automatic API grants away while it replays', () => {
    const sql = renderRestorePreamble('kb_tgt');
    expect(sql).toMatch(/FOR ROLE "kb_tgt" IN SCHEMA public\s+REVOKE .* ON TABLES FROM anon, authenticated;/);
    expect(sql).toMatch(/ON SEQUENCES FROM anon, authenticated;/);
  });

  it('lists the relations a dump creates, quoted like format(%I.%I)', () => {
    expect(relationsInDump(DUMP).sort()).toEqual(['public."Order Items"', 'public.s', 'public.t_after', 'public.v'].sort());
  });

  it('overwrite drops only own, non-platform relations the backup does not have', () => {
    const sql = renderDropExtraRelationsSql(['public.orders', "public.o'k"]);
    expect(sql).toContain("keep text[] := ARRAY['public.orders', 'public.o''k']::text[];");
    expect(sql).toContain('pg_get_userbyid(c.relowner) = current_user');
    expect(sql).toMatch(/n\.nspname <> ALL \(ARRAY\['storage', 'auth'/);
    expect(sql).toContain("CONTINUE WHEN r.qname = ANY (keep);");
    expect(sql).toContain("DROP %s IF EXISTS %s CASCADE");
    expect(sql).toMatch(/^DO \$bf_overwrite\$[\s\S]*\$bf_overwrite\$;$/);
    expect(renderDropExtraRelationsSql([])).toContain('ARRAY[]::text[]');
  });

  describe('files', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'bf-restore-spec-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('lists the extensions a dump creates, not plpgsql', () => {
      expect(extensionsInDump('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;')).toEqual(['vector']);
      expect(extensionsInDump('CREATE EXTENSION "uuid-ossp";')).toEqual(['uuid-ossp']);
      expect(extensionsInDump('create extension if not exists citext;')).toEqual(['citext']);
      expect(extensionsInDump('CREATE EXTENSION IF NOT EXISTS plpgsql WITH SCHEMA pg_catalog;')).toEqual([]);
      expect(extensionsInDump('COMMENT ON EXTENSION vector IS \'x\';')).toEqual([]);
    });

    it('scans a dump file for relations and ACL sections', async () => {
      const p = join(dir, 'dump.sql');
      await writeFile(p, DUMP);
      const scan = await scanDumpFile(p);
      expect(scan.hasAcl).toBe(true);
      expect(scan.relations).toContain('public.t_after');
      await writeFile(p, 'CREATE TABLE public.a (x int);\n');
      expect((await scanDumpFile(p)).hasAcl).toBe(false);
    });

    it('writes before + rewritten dump + after into one script', async () => {
      const p = join(dir, 'dump.sql');
      const out = join(dir, 'restore.sql');
      await writeFile(p, DUMP);
      const { stats, relations } = await writeRestoreScript(p, out, {
        sourceOwner: 'kb_src',
        targetOwner: 'kb_tgt',
        before: ['-- BEFORE'],
        after: ['-- AFTER'],
      });
      const text = await readFile(out, 'utf8');
      expect(text.startsWith('-- BEFORE\n')).toBe(true);
      expect(text.trimEnd().endsWith('-- AFTER')).toBe(true);
      expect(text).toContain('TO "kb_tgt";');
      expect(text).not.toMatch(/^GRANT .*kb_other_tenant/m);
      expect(stats.dropped).toBe(1);
      expect(relations).toContain('public.v');
    });
  });
});
