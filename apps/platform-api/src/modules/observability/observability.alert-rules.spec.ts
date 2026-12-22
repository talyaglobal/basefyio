import { ObservabilityService } from './observability.service';

/**
 * REPEATED_FAILED_PRIVILEGED_ACTIONS: a QA tester's negative-path tests (400, 404, 409, 422 ...)
 * raised one HIGH alert per failing row. Only denials (401, 403), rate limits (429), server
 and rows without an HTTP status (root actions, MCP tools) count now (server errors are the platform's failure, not the actor's), and a
 * burst updates one open alert instead of adding a new one per row.
 */

const ACTOR = '7d0f3c1e-0000-4000-8000-0000000000aa';

interface Row {
  id: string;
  actorUserId: string;
  success: boolean;
  createdAt: Date;
  metadataJson: Record<string, unknown> | null;
}
interface Alert {
  id: string;
  kind: string;
  severity: string;
  title: string;
  message: string;
  relatedAuditLogId: string | null;
  isRead: boolean;
  createdAt: Date;
}

function build() {
  const rows: Row[] = [];
  const alerts: Alert[] = [];
  const prisma = {
    auditLog: {
      findMany: jest.fn(async ({ where }: any) =>
        rows.filter(
          (r) =>
            r.actorUserId === where.actorUserId &&
            r.success === where.success &&
            r.createdAt >= where.createdAt.gte,
        ),
      ),
      count: jest.fn(),
      create: jest.fn(async ({ data }: any) => {
        const row: Row = { id: `row-${rows.length + 1}`, createdAt: new Date(), ...data };
        rows.push(row);
        return row;
      }),
    },
    rootAlert: {
      findFirst: jest.fn(async ({ where }: any) => {
        const hit = alerts
          .filter(
            (a) =>
              a.kind === where.kind &&
              a.isRead === where.isRead &&
              a.createdAt >= where.createdAt.gte &&
              (where.message.contains ? a.message.includes(where.message.contains) : a.message.startsWith(where.message.startsWith)),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        return hit ? { id: hit.id } : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const alert: Alert = { id: `alert-${alerts.length + 1}`, isRead: false, createdAt: new Date(), ...data };
        alerts.push(alert);
        return alert;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const alert = alerts.find((a) => a.id === where.id)!;
        Object.assign(alert, data);
        return alert;
      }),
    },
    user: {
      findUnique: jest.fn(async () => ({ id: ACTOR, role: 'ROOT', email: 'qa@example.test', firstName: 'Qa', lastName: 'Tester' })),
      findMany: jest.fn(async () => [{ email: 'root@example.test' }]),
    },
  };
  const email = { sendRawHtml: jest.fn(async () => undefined) };
  const svc = new ObservabilityService(prisma as any, email as any);

  /** One failed request of the actor as the HTTP audit interceptor stores it, then the rule. */
  const failHttp = async (statusCode: number) => {
    const row: Row = {
      id: `row-${rows.length + 1}`,
      actorUserId: ACTOR,
      success: false,
      createdAt: new Date(),
      metadataJson: { latencyMs: 5, method: 'POST', url: '/api/x', statusCode },
    };
    rows.push(row);
    await (svc as any).evaluateAlertRules(
      { traceId: 't', actorUserId: ACTOR, action: 'POST /api/x', resourceType: 'x', success: false, latencyMs: 5 },
      row.id,
    );
  };
  /** A failed root action (no HTTP status), through the public path. */
  const failRootAction = () =>
    svc.captureRootAction({
      traceId: 't',
      actorUserId: ACTOR,
      action: 'TEAM_INVITE_SENT',
      resourceType: 'team',
      resourceId: 'team-1',
      severity: 'HIGH',
      success: false,
      latencyMs: 12,
    });
  const kindAlerts = () => alerts.filter((a) => a.kind === 'REPEATED_FAILED_PRIVILEGED_ACTIONS');
  return { svc, prisma, email, rows, alerts, failHttp, failRootAction, kindAlerts };
}

describe('ObservabilityService REPEATED_FAILED_PRIVILEGED_ACTIONS rule', () => {
  it('does not alert on three plain client errors (400)', async () => {
    const t = build();
    for (let i = 0; i < 3; i++) await t.failHttp(400);
    expect(t.kindAlerts()).toHaveLength(0);
  });

  it('does not alert on any mix of 400, 404, 409, 413, 415 and 422', async () => {
    const t = build();
    for (const s of [400, 404, 409, 413, 415, 422, 400, 404]) await t.failHttp(s);
    expect(t.kindAlerts()).toHaveLength(0);
    expect(t.email.sendRawHtml).not.toHaveBeenCalled();
  });

  it('alerts once on three denials (403)', async () => {
    const t = build();
    for (let i = 0; i < 3; i++) await t.failHttp(403);
    expect(t.kindAlerts()).toHaveLength(1);
    expect(t.kindAlerts()[0].severity).toBe('HIGH');
    expect(t.kindAlerts()[0].message).toContain(`(${ACTOR}) produced 3 failed privileged actions`);
    expect(t.email.sendRawHtml).toHaveBeenCalledTimes(1);
  });

  it('alerts once on three unauthenticated attempts (401) and on three rate-limited ones (429)', async () => {
    const a = build();
    for (let i = 0; i < 3; i++) await a.failHttp(401);
    expect(a.kindAlerts()).toHaveLength(1);
    const b = build();
    for (let i = 0; i < 3; i++) await b.failHttp(429);
    expect(b.kindAlerts()).toHaveLength(1);
  });

  it('does not alert on server errors (500, 502, 503): the platform failed, not the actor', async () => {
    const t = build();
    for (const s of [500, 502, 503, 500, 504]) await t.failHttp(s);
    expect(t.kindAlerts()).toHaveLength(0);
    expect(t.email.sendRawHtml).not.toHaveBeenCalled();
  });

  it('makes one alert for a burst of ten 403s and keeps its count current', async () => {
    const t = build();
    for (let i = 0; i < 10; i++) await t.failHttp(403);
    expect(t.kindAlerts()).toHaveLength(1);
    expect(t.prisma.rootAlert.create).toHaveBeenCalledTimes(1);
    expect(t.prisma.rootAlert.update).toHaveBeenCalledTimes(7);
    expect(t.kindAlerts()[0].message).toContain('produced 10 failed privileged actions');
    // The mail goes out once, for the new alert, not for every update.
    expect(t.email.sendRawHtml).toHaveBeenCalledTimes(1);
  });

  it('counts only the denials and rate limits of a mixed burst', async () => {
    const t = build();
    for (const s of [400, 404, 403, 409, 422, 500]) await t.failHttp(s);
    expect(t.kindAlerts()).toHaveLength(0); // only the 403 counts
    await t.failHttp(429);
    expect(t.kindAlerts()).toHaveLength(0); // 403 + 429 = 2
    await t.failHttp(401);
    expect(t.kindAlerts()).toHaveLength(1);
    expect(t.kindAlerts()[0].message).toContain('produced 3 failed privileged actions');
    await t.failHttp(404);
    await t.failHttp(503);
    await t.failHttp(401);
    expect(t.kindAlerts()).toHaveLength(1);
    expect(t.kindAlerts()[0].message).toContain('produced 4 failed privileged actions');
  });

  it('keeps counting rows without an HTTP status (failed root actions, MCP tools)', async () => {
    const t = build();
    await t.failRootAction();
    await t.failRootAction();
    expect(t.kindAlerts()).toHaveLength(0);
    await t.failRootAction();
    expect(t.kindAlerts()).toHaveLength(1);
    // A failed root action plus two 403s from the interceptor is three as well.
    const u = build();
    await u.failHttp(403);
    await u.failHttp(400);
    await u.failHttp(403);
    expect(u.kindAlerts()).toHaveLength(0);
    await u.failRootAction();
    expect(u.kindAlerts()).toHaveLength(1);
    // MCP rows carry `status`, not `statusCode`: still counted.
    const v = build();
    for (let i = 0; i < 3; i++) {
      v.rows.push({ id: `mcp-${i}`, actorUserId: ACTOR, success: false, createdAt: new Date(), metadataJson: { tool: 'query_sql', outcome: 'error', status: 400 } });
    }
    await (v.svc as any).evaluateAlertRules({ traceId: 't', actorUserId: ACTOR, action: 'mcp.query_sql', resourceType: 'mcp', success: false, latencyMs: 1 }, 'mcp-2');
    expect(v.kindAlerts()).toHaveLength(1);
  });

  it('ignores failures older than ten minutes', async () => {
    const t = build();
    const old = new Date(Date.now() - 11 * 60 * 1000);
    for (let i = 0; i < 5; i++) {
      t.rows.push({ id: `old-${i}`, actorUserId: ACTOR, success: false, createdAt: old, metadataJson: { statusCode: 403 } });
    }
    await t.failHttp(403);
    expect(t.kindAlerts()).toHaveLength(0);
  });

  it('raises a new alert for a second burst once the first one is marked read', async () => {
    const t = build();
    for (let i = 0; i < 3; i++) await t.failHttp(403);
    expect(t.kindAlerts()).toHaveLength(1);
    await t.svc.markRootAlertRead(t.kindAlerts()[0].id);
    await t.failHttp(403);
    expect(t.kindAlerts()).toHaveLength(2);
    expect(t.kindAlerts()[1].message).toContain('produced 4 failed privileged actions');
    expect(t.email.sendRawHtml).toHaveBeenCalledTimes(2);
  });

  it('keeps one open alert per actor: another actor gets an alert of their own', async () => {
    const t = build();
    for (let i = 0; i < 3; i++) await t.failHttp(403);
    const other = 'aa0f3c1e-0000-4000-8000-0000000000bb';
    for (let i = 0; i < 3; i++) {
      t.rows.push({ id: `o-${i}`, actorUserId: other, success: false, createdAt: new Date(), metadataJson: { statusCode: 403 } });
    }
    await (t.svc as any).evaluateAlertRules({ traceId: 't', actorUserId: other, action: 'x', resourceType: 'x', success: false, latencyMs: 1 }, 'o-2');
    expect(t.kindAlerts()).toHaveLength(2);
  });
});

describe('ObservabilityService HIGH_RISK_ROOT_ACTION and the alert mail', () => {
  const deactivate = (t: ReturnType<typeof build>, target: string) =>
    (t.svc as any).evaluateAlertRules(
      { traceId: 't', actorUserId: ACTOR, action: 'AUTH_USER_DEACTIVATED', resourceType: 'user', resourceId: target, success: true, latencyMs: 5 },
      'row-x',
    );
  const highRisk = (t: ReturnType<typeof build>) => t.alerts.filter((a) => a.kind === 'HIGH_RISK_ROOT_ACTION');

  it('one open alert and one mail per actor and action within the hour, not one per row', async () => {
    const t = build();
    for (const target of ['u1', 'u2', 'u3']) await deactivate(t, target);
    expect(highRisk(t)).toHaveLength(1);
    expect(highRisk(t)[0].severity).toBe('CRITICAL');
    expect(highRisk(t)[0].message).toContain('Repeated within the last hour');
    expect(t.email.sendRawHtml).toHaveBeenCalledTimes(1);
  });

  it('escapes user-chosen names in the mail html', async () => {
    const t = build();
    (t.prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: ACTOR, role: 'ROOT', email: 'qa@example.test', firstName: '<a href="https://evil.test">click</a>', lastName: '' });
    (t.prisma.user.findMany as jest.Mock).mockImplementation(async (args: any) =>
      args?.where?.role
        ? [{ email: 'root@example.test' }]
        : [{ id: ACTOR, email: 'qa@example.test', firstName: '<b>x</b>', lastName: '' }],
    );
    await deactivate(t, ACTOR);
    const html = (t.email.sendRawHtml as jest.Mock).mock.calls[0][2] as string;
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});
