jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { AUDIT_EXPORT_MAX_ROWS, collectAccountExport, pickAuditMetadata } from './account-export.data';

const ME = 'user-me';
const OTHER = 'user-other';

/**
 * A fake platform DB holding rows of two users. Every query records its `where`, and answers
 * only with rows that match it, so a query that forgets the caller's filter leaks the other
 * user's rows into the archive and the scope assertions catch it.
 */
function fakeDb(opts: { auditRows?: number } = {}) {
  const calls: Record<string, any[]> = {};
  const rec = (model: string, args: any) => {
    (calls[model] ??= []).push(args);
  };
  const byUser = <T extends { userId: string }>(rows: T[], where: any) =>
    rows.filter((r) => (where?.userId === undefined ? true : r.userId === where.userId));
  const byTeam = <T extends { teamId: string }>(rows: T[], where: any) =>
    rows.filter((r) => (where?.teamId?.in ? where.teamId.in.includes(r.teamId) : true));
  const pick = (row: any, select: any) =>
    select ? Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]])) : row;

  const tokens = [
    { userId: ME, id: 't1', name: 'ci', tokenPrefix: 'bf_pat_ab', tokenHash: 'HASH-ME', scopes: ['projects:read'], status: 'active', teamId: null, expiresAt: null, lastUsedAt: null, createdAt: new Date(1) },
    { userId: OTHER, id: 't2', name: 'x', tokenPrefix: 'bf_pat_cd', tokenHash: 'HASH-OTHER', scopes: [], status: 'active', teamId: null, expiresAt: null, lastUsedAt: null, createdAt: new Date(1) },
  ];
  const members = [
    { userId: ME, role: 'OWNER', createdAt: new Date(1), team: { id: 'team-personal', name: 'Me', slug: 'me', kind: 'PERSONAL', personalForUserId: ME, createdAt: new Date(1) } },
    { userId: ME, role: 'MEMBER', createdAt: new Date(2), team: { id: 'team-acme', name: 'Acme', slug: 'acme', kind: 'COMPANY', personalForUserId: null, createdAt: new Date(1) } },
    { userId: OTHER, role: 'OWNER', createdAt: new Date(1), team: { id: 'team-acme', name: 'Acme', slug: 'acme', kind: 'COMPANY', personalForUserId: null, createdAt: new Date(1) } },
  ];
  const invoices = [
    { id: 'inv-me', teamId: 'team-personal', stripeInvoiceId: 'in_secret', invoiceUrl: 'https://pay/x', status: 'paid', amountDue: 900, amountPaid: 900, currency: 'usd', periodStart: null, periodEnd: null, createdAt: new Date(3) },
    { id: 'inv-acme', teamId: 'team-acme', stripeInvoiceId: 'in_acme', invoiceUrl: null, status: 'paid', amountDue: 5000, amountPaid: 5000, currency: 'usd', periodStart: null, periodEnd: null, createdAt: new Date(3) },
  ];
  const audit = Array.from({ length: opts.auditRows ?? 2 }, (_, i) => ({
    id: `a${String(i).padStart(6, '0')}`,
    actorUserId: ME,
    createdAt: new Date(10_000_000 - i),
    action: 'POST /api/x',
    resourceType: 'x',
    resourceId: null,
    severity: 'LOW',
    success: true,
    beforeJson: { secret: 'before' },
    afterJson: { requestBody: { password: 'x' } },
    metadataJson: { method: 'POST', url: '/api/auth/cli-login?state=SECRET', statusCode: 200, ipAddress: '1.2.3.4', userAgent: 'UA', query: 'state=SECRET', requestBody: { token: 'x' } },
  }));
  audit.push({ ...audit[0], id: 'other-audit', actorUserId: OTHER });

  const db = {
    user: {
      findUnique: async (args: any) => {
        rec('user', args);
        if (args.where.id !== ME) return null;
        return pick(
          {
            id: ME, email: 'me@example.com', firstName: 'Me', lastName: 'Myself', role: 'USER', avatarUrl: null, githubUsername: null,
            createdAt: new Date(1), lastLoginAt: new Date(2), mfaEnrolledAt: null, lastLoginFingerprint: 'FP-SECRET',
            notifySignIn: true, notifySignInNewDevice: false, notifyTeamInvite: true, notifyBrowserPush: false,
            toursAutoEnabled: true, toursSeen: ['home'], marketingConsentAt: new Date(5), marketingConsentSource: 'signup_form',
            marketingOptOutAt: null, disabledAt: null, locale: 'pt-BR',
          },
          args.select,
        );
      },
    },
    teamMember: { findMany: async (args: any) => (rec('teamMember', args), byUser(members, args.where)) },
    subscription: { findMany: async (args: any) => (rec('subscription', args), []) },
    invoice: { findMany: async (args: any) => (rec('invoice', args), byTeam(invoices, args.where).map((r) => pick(r, args.select))) },
    billingAccount: { findMany: async (args: any) => (rec('billingAccount', args), []) },
    platformApiToken: {
      findMany: async (args: any) => (rec('platformApiToken', args), byUser(tokens, args.where).map((r) => pick(r, args.select))),
    },
    auditLog: {
      findMany: async (args: any) => {
        rec('auditLog', args);
        let rows = audit.filter((r) => r.actorUserId === args.where.actorUserId);
        if (args.cursor) rows = rows.slice(rows.findIndex((r) => r.id === args.cursor.id) + (args.skip ?? 0));
        return rows.slice(0, args.take).map((r) => pick(r, args.select));
      },
    },
    feedback: { findMany: async (args: any) => (rec('feedback', args), []) },
    feedbackComment: { findMany: async (args: any) => (rec('feedbackComment', args), []) },
    migrationConsent: { findMany: async (args: any) => (rec('migrationConsent', args), []) },
  };
  return { db, calls };
}

const consent = async () => ({
  termsAcceptedAt: ['2026-12-17T10:00:00Z'],
  termsVersion: ['2026-12-17'],
  privacyVersion: ['2026-12-17'],
  phoneNumber: ['+90 555'],
});

describe('collectAccountExport', () => {
  it('scopes every query to the caller (user id, actor id, or the teams the caller is in)', async () => {
    const { db, calls } = fakeDb();
    await collectAccountExport(db as any, ME, consent);

    expect(calls.user[0].where).toEqual({ id: ME });
    expect(calls.teamMember[0].where).toEqual({ userId: ME });
    expect(calls.platformApiToken[0].where).toEqual({ userId: ME });
    expect(calls.feedback[0].where).toEqual({ userId: ME });
    expect(calls.feedbackComment[0].where).toEqual({ userId: ME });
    expect(calls.migrationConsent[0].where).toEqual({ userId: ME });
    for (const c of calls.auditLog) expect(c.where).toEqual({ actorUserId: ME });
    // Billing only for organizations the caller owns; a team where they are a member is left out.
    expect(calls.invoice[0].where).toEqual({ teamId: { in: ['team-personal'] } });
    expect(calls.subscription[0].where).toEqual({ teamId: { in: ['team-personal'] } });
  });

  it("never carries another user's rows, token hashes, audit snapshots or request secrets", async () => {
    const { db } = fakeDb();
    const out = await collectAccountExport(db as any, ME, consent);
    const text = JSON.stringify(out.json) + out.readme;

    expect(text).not.toContain(OTHER);
    expect(text).not.toContain('HASH-ME');
    expect(text).not.toContain('HASH-OTHER');
    expect(text).not.toMatch(/tokenHash/);
    expect(text).not.toContain('in_secret'); // Stripe invoice id
    expect(text).not.toContain('https://pay/x');
    expect(text).not.toContain('inv-acme');
    expect(text).not.toContain('FP-SECRET');
    expect(text).not.toContain('SECRET'); // query string of an audited request
    expect(text).not.toContain('before');
    expect(text).not.toContain('requestBody');
    expect(text).not.toContain('+90 555'); // Keycloak attributes other than consent

    expect((out.json['api-tokens.json'] as any[]).map((t) => t.tokenPrefix)).toEqual(['bf_pat_ab']);
    expect((out.json['memberships.json'] as any[]).map((m) => [m.organizationId, m.role])).toEqual([
      ['team-personal', 'OWNER'],
      ['team-acme', 'MEMBER'],
    ]);
    const c = out.json['consent.json'] as any;
    expect(c.termsOfService).toEqual({ acceptedAt: '2026-12-17T10:00:00Z', termsVersion: '2026-12-17', privacyNoticeVersion: '2026-12-17' });
    expect(c.marketing.consentSource).toBe('signup_form');
    expect((out.json['profile.json'] as any).notifications.productNews).toBe(true);
    expect((out.json['profile.json'] as any).locale).toBe('pt-BR');
    expect(out.readme).toContain('interface language');
    expect(out.readme).toContain('Not included');
  });

  it('keeps the newest audit entries up to the cap and says it was cut', async () => {
    const { db } = fakeDb({ auditRows: AUDIT_EXPORT_MAX_ROWS + 3 });
    const out = await collectAccountExport(db as any, ME, consent);
    const audit = out.json['audit-log.json'] as any;
    expect(audit.entries).toHaveLength(AUDIT_EXPORT_MAX_ROWS);
    expect(audit.truncated).toBe(true);
    expect(audit.entries[0].id).toBe('a000000');
    expect(out.readme).toContain(`Only the newest ${AUDIT_EXPORT_MAX_ROWS}`);
  });

  it('exports only the request fields of audit metadata, without the query string', () => {
    expect(
      pickAuditMetadata({ method: 'GET', url: '/a?token=x', statusCode: 200, ipAddress: '1.1.1.1', userAgent: 'u', requestBody: { p: 1 } }),
    ).toEqual({ method: 'GET', url: '/a', statusCode: 200, ipAddress: '1.1.1.1', userAgent: 'u' });
    expect(pickAuditMetadata(null)).toBeNull();
  });
});
