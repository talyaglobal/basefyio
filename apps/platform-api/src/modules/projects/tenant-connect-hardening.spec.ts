import { foreignConnects, planTenantConnectHardening, quoteIdent, type ConnectGrant } from './tenant-connect-hardening';

const g = (datname: string, grantee: string, owner = 'basefyio'): ConnectGrant => ({ datname, owner, grantee });

const PROJECTS = [
  { dbName: 'kb_aaa', roles: ['kb_user_a', 'kb_ro_a', 'kb_xr_a1'] },
  { dbName: 'kb_bbb', roles: ['kb_user_b'] },
];

describe('planTenantConnectHardening (#339)', () => {
  it('closes a project database still open to PUBLIC and leaves its own roles', () => {
    const plan = planTenantConnectHardening(
      [g('kb_aaa', 'PUBLIC'), g('kb_aaa', 'basefyio'), g('kb_aaa', 'kb_user_a'), g('kb_aaa', 'kb_xr_a1')],
      PROJECTS,
    );
    expect(plan.statements).toEqual(['REVOKE CONNECT ON DATABASE "kb_aaa" FROM PUBLIC;']);
    expect(plan.findings).toEqual([{ kind: 'project_db_open_to_public', datname: 'kb_aaa', fixed: true }]);
  });

  it("revokes a tenant role's CONNECT on another tenant's database and on platform databases", () => {
    const plan = planTenantConnectHardening(
      [g('kb_bbb', 'kb_user_b'), g('kb_bbb', 'kb_user_a'), g('keycloak', 'kb_ro_a', 'keycloak')],
      PROJECTS,
    );
    expect(plan.statements).toEqual([
      'REVOKE CONNECT ON DATABASE "kb_bbb" FROM "kb_user_a";',
      'REVOKE CONNECT ON DATABASE "keycloak" FROM "kb_ro_a";',
    ]);
    expect(plan.findings.map((f) => f.kind)).toEqual(['tenant_role_on_foreign_db', 'tenant_role_on_foreign_db']);
  });

  it('reports platform databases open to PUBLIC and only closes the ones named, keeping owner and listed roles', () => {
    const grants = [g('keycloak', 'PUBLIC', 'keycloak'), g('kolaybase', 'PUBLIC', 'kolaybase'), g('postgres', 'PUBLIC')];
    const report = planTenantConnectHardening(grants, PROJECTS);
    expect(report.statements).toEqual([]);
    expect(report.findings.every((f) => f.kind === 'system_db_left_open' && !f.fixed)).toBe(true);

    const closed = planTenantConnectHardening(grants, PROJECTS, { closeSystem: ['keycloak'], keepConnect: ['kc_service'] });
    expect(closed.statements).toEqual([
      'GRANT CONNECT ON DATABASE "keycloak" TO "keycloak";',
      'GRANT CONNECT ON DATABASE "keycloak" TO "kc_service";',
      'REVOKE CONNECT ON DATABASE "keycloak" FROM PUBLIC;',
    ]);
    expect(closed.findings.filter((f) => f.kind === 'system_db_left_open').map((f) => f.datname)).toEqual(['kolaybase', 'postgres']);
  });

  it('is a no-op on a cluster that is already hardened (idempotent)', () => {
    const plan = planTenantConnectHardening(
      [g('kb_aaa', 'basefyio'), g('kb_aaa', 'kb_user_a'), g('kb_bbb', 'kb_user_b'), g('keycloak', 'keycloak', 'keycloak')],
      PROJECTS,
      { closeSystem: ['keycloak'] },
    );
    expect(plan).toEqual({ findings: [], statements: [] });
  });

  it('never touches template0, refuses to close a project database as a platform one or to keep a tenant role', () => {
    expect(planTenantConnectHardening([g('template0', 'PUBLIC')], PROJECTS).statements).toEqual([]);
    expect(() => planTenantConnectHardening([], PROJECTS, { closeSystem: ['kb_aaa'] })).toThrow(/project database/);
    expect(() =>
      planTenantConnectHardening([g('keycloak', 'PUBLIC', 'keycloak')], PROJECTS, { closeSystem: ['keycloak'], keepConnect: ['kb_user_a'] }),
    ).toThrow(/tenant role/);
  });

  it('revokes CONNECT granted to a shared request role, which every tenant owner is a member of', () => {
    const plan = planTenantConnectHardening(
      [g('kb_bbb', 'kb_user_b'), g('kb_bbb', 'authenticated'), g('keycloak', 'service_role', 'keycloak'), g('kb_aaa', 'anon')],
      PROJECTS,
    );
    expect(plan.statements).toEqual([
      'REVOKE CONNECT ON DATABASE "kb_bbb" FROM "authenticated";',
      'REVOKE CONNECT ON DATABASE "keycloak" FROM "service_role";',
      'REVOKE CONNECT ON DATABASE "kb_aaa" FROM "anon";',
    ]);
    expect(plan.findings.every((f) => f.kind === 'shared_role_connect' && f.fixed)).toBe(true);
    expect(() =>
      planTenantConnectHardening([g('keycloak', 'PUBLIC', 'keycloak')], PROJECTS, { closeSystem: ['keycloak'], keepConnect: ['service_role'] }),
    ).toThrow(/shared request role/);
  });

  it('foreignConnects lists only the databases a tenant role reaches that are not its own', () => {
    const leaks = foreignConnects(
      [
        { role: 'kb_user_a', datname: 'kb_aaa' },
        { role: 'kb_user_a', datname: 'kb_bbb' },
        { role: 'kb_ro_a', datname: 'keycloak' },
        { role: 'kb_user_b', datname: 'kb_bbb' },
        { role: 'basefyio', datname: 'kb_aaa' },
      ],
      PROJECTS,
    );
    expect(leaks).toEqual([
      { role: 'kb_user_a', datname: 'kb_bbb' },
      { role: 'kb_ro_a', datname: 'keycloak' },
    ]);
  });

  it('refuses identifiers that could break out of quoting', () => {
    expect(quoteIdent('kb_user_a')).toBe('"kb_user_a"');
    expect(() => quoteIdent('x"; DROP DATABASE y; --')).toThrow();
  });
});
