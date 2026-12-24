import {
  ADVISOR_ROW_LIMIT,
  ADVISOR_RULES,
  EXCLUDED_SCHEMAS,
  countFindings,
  noPrimaryKeyRule,
  privateBucketFindings,
  qualified,
  quoteIdent,
  rlsDisabledRule,
  rlsNoPolicyRule,
  securityDefinerSearchPathRule,
  securityDefinerExposedRule,
  authPolicyFindings,
  securityDefinerViewRule,
  securityDefinerViewChainRule,
  extensionRelationExposedRule,
  sortFindings,
  truncateIdent,
  unindexedForeignKeyRule,
  unusedIndexRule,
} from './advisor-rules';

describe('private_bucket_no_rule (#320)', () => {
  it('flags private buckets with no rule and offers the rules as one-click choices', () => {
    const out = privateBucketFindings(
      [
        { name: 'files', public: false },
        { name: 'avatars', public: false },
        { name: 'site', public: true },
      ],
      [{ bucket: 'avatars' }],
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: 'private_bucket_no_rule:files',
      severity: 'warn',
      category: 'security',
      entity: 'storage.files',
      action: { kind: 'storage_policy', bucket: 'files', choices: ['owner-only', 'owner-write', 'authenticated-read'] },
    });
  });

  it('finds nothing when every private bucket has a rule', () => {
    expect(privateBucketFindings([{ name: 'a', public: false }], [{ bucket: 'a' }])).toEqual([]);
  });
});

describe('AdvisorsService storage findings (#320)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AdvisorsService } = require('./advisors.service');
  const empty = { generatedAt: 'x', counts: countFindings([]), findings: [], skippedRules: [] };

  it('adds the bucket findings to the report', async () => {
    const svc = new AdvisorsService(
      {} as any,
      { listBuckets: jest.fn().mockResolvedValue([{ name: 'files', public: false }]) } as any,
      { listPolicies: jest.fn().mockResolvedValue([]) } as any,
    );
    const r = await svc.withStorageFindings('p1', 'u1', empty);
    expect(r.findings.map((f: any) => f.ruleId)).toEqual(['private_bucket_no_rule']);
    expect(r.counts.security).toBe(1);
  });

  it('a storage failure is a skipped rule, never a failed scan', async () => {
    const svc = new AdvisorsService(
      {} as any,
      { listBuckets: jest.fn().mockRejectedValue(new Error('store down')) } as any,
      { listPolicies: jest.fn().mockResolvedValue([]) } as any,
    );
    const r = await svc.withStorageFindings('p1', 'u1', empty);
    expect(r.skippedRules).toEqual([{ ruleId: 'private_bucket_no_rule', reason: 'store down', code: 'FAILED' }]);
  });
});

describe('quoteIdent', () => {
  it('leaves plain lower-case names bare', () => {
    expect(quoteIdent('todos')).toBe('todos');
    expect(quoteIdent('user_id')).toBe('user_id');
  });

  it('quotes upper case, spaces, reserved words and leading digits', () => {
    expect(quoteIdent('Todos')).toBe('"Todos"');
    expect(quoteIdent('my table')).toBe('"my table"');
    expect(quoteIdent('user')).toBe('"user"');
    expect(quoteIdent('order')).toBe('"order"');
    expect(quoteIdent('1st')).toBe('"1st"');
  });

  it('doubles embedded double quotes', () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
    expect(quoteIdent('x"; DROP TABLE y; --')).toBe('"x""; DROP TABLE y; --"');
    expect(qualified('Sales', 'Order "x"')).toBe('"Sales"."Order ""x"""');
  });

  it('cuts identifiers at 63 bytes on a character boundary', () => {
    expect(truncateIdent('a'.repeat(80))).toHaveLength(63);
    const cut = truncateIdent('ş'.repeat(40)); // 2 bytes each
    expect(Buffer.byteLength(cut, 'utf8')).toBeLessThanOrEqual(63);
    expect(cut).toBe('ş'.repeat(31));
  });
});

describe('rule SQL', () => {
  it.each(ADVISOR_RULES.map((r) => [r.id, r] as const))('%s is one bounded catalog SELECT', (_id, rule) => {
    const sql = rule.sql.trim();
    expect(sql).toMatch(/^(SELECT|WITH)\b/);
    expect(sql).toContain(`LIMIT ${ADVISOR_ROW_LIMIT}`);
    expect(sql).not.toContain(';');
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|GRANT|REVOKE|TRUNCATE)\s/);
    for (const s of ['auth', 'storage', 'extensions', 'information_schema', 'realtime']) {
      expect(sql).toContain(`'${s}'`);
    }
    expect(sql).toContain("NOT LIKE 'pg\\_%'");
    expect(sql).toContain("NOT LIKE '\\_bf\\_%'");
  });

  it('excludes the platform schemas', () => {
    expect(EXCLUDED_SCHEMAS).toEqual(expect.arrayContaining(['auth', 'storage', 'extensions', 'pg_catalog']));
  });

  it('rule ids are unique', () => {
    const ids = ADVISOR_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('rls_disabled', () => {
  it('is an error when anon or authenticated may write', () => {
    const [f] = rlsDisabledRule.map([{ schema: 'public', table: 'todos', writers: ['anon', 'authenticated'] }]);
    expect(f).toMatchObject({
      id: 'rls_disabled:public.todos',
      severity: 'error',
      category: 'security',
      entity: 'public.todos',
    });
    expect(f.detail).toContain('anon and authenticated roles');
    expect(f.fixSql.split('\n')[0]).toBe('ALTER TABLE public.todos ENABLE ROW LEVEL SECURITY;');
  });

  it('is a warning without public writers, and accepts the text array form', () => {
    const [f] = rlsDisabledRule.map([{ schema: 'public', table: 'Notes', writers: '{}' }]);
    expect(f.severity).toBe('warn');
    expect(f.fixSql).toContain('ALTER TABLE public."Notes" ENABLE ROW LEVEL SECURITY;');
    const [g] = rlsDisabledRule.map([{ schema: 'public', table: 't', writers: '{anon}' }]);
    expect(g.severity).toBe('error');
  });
});

describe('rls_enabled_no_policy', () => {
  it('suggests a policy on a quoted table', () => {
    const [f] = rlsNoPolicyRule.map([{ schema: 'app', table: 'User Data' }]);
    expect(f).toMatchObject({ severity: 'info', category: 'security', entity: 'app.User Data' });
    expect(f.fixSql).toContain('CREATE POLICY "authenticated can read" ON app."User Data"');
  });
});

describe('security_definer_view (#296)', () => {
  it('is an error when anon can read a view over an RLS table, with the one-line fix', () => {
    const [f] = securityDefinerViewRule.map([
      { schema: 'public', view: 'open_todos', rls_tables: ['public.todos'], readers: ['anon', 'authenticated'], supports_invoker: true },
    ]);
    expect(f).toMatchObject({
      id: 'security_definer_view:public.open_todos',
      severity: 'error',
      category: 'security',
      entity: 'public.open_todos',
      fixSql: 'ALTER VIEW public.open_todos SET (security_invoker = true);',
    });
    expect(f.detail).toContain('public.todos');
    expect(f.detail).toContain('anon');
  });

  it('is a warning when only authenticated can read it, and quotes names', () => {
    const [f] = securityDefinerViewRule.map([
      { schema: 'app', view: 'My View', rls_tables: '{app.a,app.b}', readers: '{authenticated}', supports_invoker: 't' },
    ]);
    expect(f.severity).toBe('warn');
    expect(f.fixSql).toBe('ALTER VIEW app."My View" SET (security_invoker = true);');
    expect(f.detail).toContain('app.a, app.b');
  });

  it('suggests revoking the API grants on a server without security_invoker', () => {
    const [f] = securityDefinerViewRule.map([
      { schema: 'public', view: 'v', rls_tables: ['public.t'], readers: ['anon'], supports_invoker: false },
    ]);
    expect(f.fixSql).toContain('REVOKE SELECT ON public.v FROM anon, authenticated;');
  });

  it('is info when no API role can read the view yet, and says what would expose it (#409)', () => {
    const [f] = securityDefinerViewRule.map([
      { schema: 'public', view: 'v_secret', rls_tables: ['public.t_secret'], readers: [], supports_invoker: true },
    ]);
    expect(f.severity).toBe('info');
    expect(f.detail).toContain('cannot read it today');
    expect(f.fixSql).toBe('ALTER VIEW public.v_secret SET (security_invoker = true);');
    expect(securityDefinerViewRule.sql).not.toContain('HAVING');
  });

  it('reads only views without security_invoker that sit on RLS tables', () => {
    expect(securityDefinerViewRule.sql).toContain("v.relkind = 'v'");
    expect(securityDefinerViewRule.sql).toContain('t.relrowsecurity');
    expect(securityDefinerViewRule.sql).toContain("'security_invoker=true'");
  });
});

describe('unindexed_foreign_key', () => {
  it('builds a CREATE INDEX on the key columns', () => {
    const [f] = unindexedForeignKeyRule.map([
      { schema: 'public', table: 'comments', constraint: 'comments_post_id_fkey', columns: ['post_id'] },
    ]);
    expect(f).toMatchObject({
      id: 'unindexed_foreign_key:public.comments.comments_post_id_fkey',
      severity: 'warn',
      category: 'performance',
      entity: 'public.comments',
    });
    expect(f.fixSql).toBe('CREATE INDEX IF NOT EXISTS comments_post_id_idx ON public.comments (post_id);');
  });

  it('quotes multi-column, mixed-case and quote-bearing names', () => {
    const [f] = unindexedForeignKeyRule.map([
      { schema: 'Shop', table: 'Order"Lines', constraint: 'fk', columns: '{OrderId,"line no"}' },
    ]);
    expect(f.fixSql).toBe(
      'CREATE INDEX IF NOT EXISTS "Order""Lines_OrderId_line no_idx" ON "Shop"."Order""Lines" ("OrderId", "line no");',
    );
  });
});

describe('security_definer_search_path', () => {
  it('pins the search_path with the function signature', () => {
    const [f] = securityDefinerSearchPathRule.map([{ schema: 'public', name: 'GetUser', args: 'uid uuid, n integer' }]);
    expect(f).toMatchObject({ severity: 'warn', category: 'security', entity: 'public.GetUser(uid uuid, n integer)' });
    expect(f.fixSql).toBe('ALTER FUNCTION public."GetUser"(uid uuid, n integer) SET search_path = public, pg_temp;');
  });
});

describe('security_definer_exposed (#440)', () => {
  it('reports who may call it, and revokes from PUBLIC as well as the API roles', () => {
    const [f] = securityDefinerExposedRule.map([
      { schema: 'public', name: 'admin_stats', args: '', callers: ['anon', 'authenticated'] },
    ]);
    expect(f).toMatchObject({
      id: 'security_definer_exposed:public.admin_stats()',
      severity: 'warn',
      category: 'security',
      entity: 'public.admin_stats()',
    });
    expect(f.detail).toContain('anon and authenticated');
    expect(f.detail).toContain('signed-in user');
    expect(f.fixSql).toBe(
      'REVOKE EXECUTE ON FUNCTION public.admin_stats() FROM PUBLIC, anon, authenticated;\n' +
        'GRANT EXECUTE ON FUNCTION public.admin_stats() TO service_role;',
    );
  });

  it('reads the grants by role oid, skips trigger functions and needs one API role to match', () => {
    const sql = securityDefinerExposedRule.sql;
    expect(sql).toContain('p.prosecdef');
    expect(sql).toContain("has_function_privilege(r.oid, p.oid, 'EXECUTE')");
    expect(sql).toContain("'trigger'::regtype");
    expect(sql).toContain("r.rolname IN ('anon', 'authenticated')");
  });

  it('parses the callers array from its text form', () => {
    const [f] = securityDefinerExposedRule.map([{ schema: 'public', name: 'f', args: 'x int', callers: '{anon}' }]);
    expect(f.detail).toContain('and anon may execute it');
    expect(f.detail).not.toContain('signed-in user of your app');
  });
});

describe('auth_brute_force_disabled (#439)', () => {
  it('warns only when the protection is off', () => {
    expect(authPolicyFindings({ bruteForceProtected: true })).toEqual([]);
    expect(authPolicyFindings(null)).toEqual([]);
    const [f] = authPolicyFindings({ bruteForceProtected: false });
    expect(f).toMatchObject({ ruleId: 'auth_brute_force_disabled', severity: 'warn', category: 'security' });
  });

  it('the service adds it from the realm policies and never fails the scan', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AdvisorsService } = require('./advisors.service');
    const empty = { generatedAt: 'x', counts: countFindings([]), findings: [], skippedRules: [] };
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ keycloakRealm: 'kb-p1' }) } };
    const off = new AdvisorsService({} as any, undefined, undefined, prisma as any, {
      getRealmPolicies: jest.fn().mockResolvedValue({ bruteForceProtected: false }),
    } as any);
    const r = await off.withAuthFindings('p1', empty);
    expect(r.findings.map((x: any) => x.ruleId)).toEqual(['auth_brute_force_disabled']);

    const down = new AdvisorsService({} as any, undefined, undefined, prisma as any, {
      getRealmPolicies: jest.fn().mockRejectedValue(new Error('kc down')),
    } as any);
    const r2 = await down.withAuthFindings('p1', empty);
    expect(r2.findings).toEqual([]);
    expect(r2.skippedRules).toEqual([{ ruleId: 'auth_brute_force_disabled', reason: 'kc down', code: 'FAILED' }]);
  });
});

describe('unused_index', () => {
  it('suggests dropping the index', () => {
    const [f] = unusedIndexRule.map([
      { schema: 'public', table: 'events', index: 'events_Kind_idx', index_bytes: 5 * 1024 * 1024, stats_since: new Date('2026-10-01T00:00:00Z') },
    ]);
    expect(f).toMatchObject({ severity: 'info', category: 'performance', entity: 'public.events_Kind_idx' });
    expect(f.detail).toContain('5.0 MB');
    expect(f.detail).toContain('2026-10-01');
    expect(f.fixSql).toBe('DROP INDEX IF EXISTS public."events_Kind_idx";');
  });

  it('ignores unique, primary, constraint and FK-covering indexes and small tables in SQL', () => {
    const sql = unusedIndexRule.sql;
    expect(sql).toContain('s.idx_scan = 0');
    expect(sql).toContain('NOT i.indisunique');
    expect(sql).toContain('NOT i.indisprimary');
    expect(sql).toContain('ic.conindid = s.indexrelid');
    expect(sql).toContain("con.contype = 'f'");
    expect(sql).toContain('pg_relation_size(s.relid) >=');
    expect(sql).toContain('stats_reset');
  });
});

describe('no_primary_key', () => {
  it('adds an identity column, or a key on an existing id', () => {
    const [a] = noPrimaryKeyRule.map([{ schema: 'public', table: 'logs', has_id: false }]);
    expect(a.fixSql).toBe('ALTER TABLE public.logs ADD COLUMN id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY;');
    const [b] = noPrimaryKeyRule.map([{ schema: 'public', table: 'logs', has_id: true }]);
    expect(b.fixSql).toContain('ALTER TABLE public.logs ADD PRIMARY KEY (id);');
  });
});

describe('sorting and counts', () => {
  it('orders by category then severity and counts both', () => {
    const findings = [
      ...unindexedForeignKeyRule.map([{ schema: 'public', table: 'b', constraint: 'fk', columns: ['a_id'] }]),
      ...rlsNoPolicyRule.map([{ schema: 'public', table: 'c' }]),
      ...rlsDisabledRule.map([{ schema: 'public', table: 'b', writers: ['anon'] }]),
    ];
    const sorted = sortFindings(findings);
    expect(sorted.map((f) => f.ruleId)).toEqual(['unindexed_foreign_key', 'rls_disabled', 'rls_enabled_no_policy']);
    expect(countFindings(sorted)).toEqual({ total: 3, error: 1, warn: 1, info: 1, security: 2, performance: 1 });
  });
});

describe('extension_relation_exposed (#409, #408)', () => {
  it('flags an extension view the anon role can read, with a platform note when the role does not own it', () => {
    const [f] = extensionRelationExposedRule.map([
      { schema: 'public', name: 'pg_stat_statements', extension: 'pg_stat_statements', owned: false, readers: ['anon', 'authenticated'] },
    ]);
    expect(f).toMatchObject({
      id: 'extension_relation_exposed:public.pg_stat_statements',
      severity: 'error',
      category: 'security',
      entity: 'public.pg_stat_statements',
    });
    expect(f.detail).toContain('anon and authenticated');
    expect(f.fixSql).toContain('owned by the platform');
  });

  it('gives the REVOKE when the project role owns it', () => {
    const [f] = extensionRelationExposedRule.map([
      { schema: 'app', name: 'Ext Table', extension: 'x', owned: 't', readers: '{authenticated}' },
    ]);
    expect(f.severity).toBe('warn');
    expect(f.fixSql).toBe('REVOKE SELECT ON app."Ext Table" FROM PUBLIC, anon, authenticated;');
  });

  it('reads only extension members and leaves PostGIS reference tables out', () => {
    expect(extensionRelationExposedRule.sql).toContain("d.deptype = 'e'");
    expect(extensionRelationExposedRule.sql).toContain("'spatial_ref_sys'");
  });
});

describe('security_definer_view_chain (#608)', () => {
  it('reports the outer view and puts the fix on each owner-rights view in the chain', () => {
    const [f] = securityDefinerViewChainRule.map([
      { schema: 'public', view: 'qa2_vv2', definer_views: ['public.qa2_v2', 'app.My View'], readers: ['anon', 'authenticated'], supports_invoker: true },
    ]);
    expect(f).toMatchObject({
      id: 'security_definer_view_chain:public.qa2_vv2',
      ruleId: 'security_definer_view_chain',
      severity: 'error',
      category: 'security',
      entity: 'public.qa2_vv2',
    });
    expect(f.fixSql).toBe(
      'ALTER VIEW public.qa2_v2 SET (security_invoker = true);\nALTER VIEW app."My View" SET (security_invoker = true);',
    );
    expect(f.detail).toContain('public.qa2_v2');
    expect(f.detail).toContain('even if it was created with security_invoker = true');
  });

  it('is a warning for authenticated only, info when no API role can read it', () => {
    const warn = securityDefinerViewChainRule.map([
      { schema: 'public', view: 'v', definer_views: '{public.inner}', readers: '{authenticated}', supports_invoker: 't' },
    ])[0];
    const info = securityDefinerViewChainRule.map([
      { schema: 'public', view: 'v', definer_views: ['public.inner'], readers: [], supports_invoker: true },
    ])[0];
    expect(warn.severity).toBe('warn');
    expect(info.severity).toBe('info');
  });

  it('suggests revoking the API grants on a server without security_invoker', () => {
    const [f] = securityDefinerViewChainRule.map([
      { schema: 'public', view: 'v', definer_views: ['public.inner'], readers: ['anon'], supports_invoker: false },
    ]);
    expect(f.fixSql).toContain('REVOKE SELECT ON public.v FROM anon, authenticated;');
  });

  it('follows views through views and skips views that are already reported by the direct rule', () => {
    expect(securityDefinerViewChainRule.sql).toContain('WITH RECURSIVE');
    expect(securityDefinerViewChainRule.sql).toContain('WHERE v.oid NOT IN (SELECT oid FROM definer)');
  });
});

describe('params: what a finding says, for the text of the dashboard', () => {
  const one = (rule: { map(rows: any[]): { params: object }[] }, row: object) => rule.map([{ schema: 'public', ...row }])[0].params;

  it('says who may write, and how many policies are not applied', () => {
    expect(one(rlsDisabledRule, { table: 't', writers: ['anon', 'authenticated'], policies: 2 })).toEqual({ writers: 'both', policies: 2 });
    expect(one(rlsDisabledRule, { table: 't', writers: '{authenticated}', policies: 0 })).toEqual({ writers: 'authenticated', policies: 0 });
    expect(one(rlsDisabledRule, { table: 't', writers: [], policies: 0 })).toEqual({ writers: 'none', policies: 0 });
  });

  it('sends plain values: names, numbers, bytes and ISO dates', () => {
    expect(one(unindexedForeignKeyRule, { table: 't', constraint: 'fk', columns: ['a', 'b'] })).toEqual({ constraint: 'fk', table: 't', columns: 'a, b' });
    expect(one(unusedIndexRule, { table: 't', index: 'i', index_bytes: '8192', stats_since: new Date('2026-12-01T10:00:00Z') })).toEqual({
      table: 't',
      indexBytes: 8192,
      since: '2026-12-01T10:00:00.000Z',
    });
    expect(one(unusedIndexRule, { table: 't', index: 'i', index_bytes: 1, stats_since: null })).toEqual({ table: 't', indexBytes: 1 });
    expect(one(securityDefinerViewRule, { view: 'v', rls_tables: ['public.a', 'public.b'], readers: ['anon'] })).toEqual({
      tables: 'public.a, public.b',
      tableCount: 2,
      readers: 'anon',
    });
    expect(one(securityDefinerExposedRule, { name: 'f', args: '', callers: ['authenticated'] })).toEqual({
      callers: 'authenticated',
      sql: 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;',
    });
  });

  it('sends the request of a bucket rule', () => {
    expect(privateBucketFindings([{ name: 'files', public: false }], [])[0].params).toEqual({
      bucket: 'files',
      request: 'PUT /api/projects/:projectId/storage/buckets/files/policy {"mode":"owner-only"}',
    });
  });
});
