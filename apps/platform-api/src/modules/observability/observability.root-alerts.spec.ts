import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ObservabilityService, parseRootAlertStatus } from './observability.service';
import { ObservabilityController } from './observability.controller';
import { ManagementPermissionGuard } from '../../common/guards/management-permission.guard';
import { MANAGEMENT_PERMISSION_KEY } from '../../common/decorators/management-permission.decorator';
import { classifyHttpAudit } from '../../common/interceptors/http-audit-class';

const ALERT_ID = '5b0c8a3e-0000-4000-8000-000000000001';
const ROOT_ID = 'root-user-1';

function alertRow(over: Record<string, unknown> = {}) {
  return {
    id: ALERT_ID,
    kind: 'HIGH_RISK_ROOT_ACTION',
    severity: 'CRITICAL',
    title: 't',
    message: 'm',
    relatedAuditLogId: null,
    isRead: false,
    isResolved: false,
    resolvedAt: null,
    resolvedById: null,
    resolutionNote: null,
    createdAt: new Date('2026-12-19T10:00:00Z'),
    ...over,
  };
}

function build() {
  const prisma = {
    rootAlert: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(async ({ data }: any) => alertRow(data)),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    team: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { svc: new ObservabilityService(prisma as any, {} as any), prisma };
}

describe('parseRootAlertStatus', () => {
  it('defaults to open and accepts open, resolved and all', () => {
    expect(parseRootAlertStatus(undefined)).toBe('open');
    expect(parseRootAlertStatus('')).toBe('open');
    expect(parseRootAlertStatus('bogus')).toBe('open');
    expect(parseRootAlertStatus('RESOLVED')).toBe('resolved');
    expect(parseRootAlertStatus('done')).toBe('resolved');
    expect(parseRootAlertStatus('all')).toBe('all');
  });
});

describe('ObservabilityService root alert resolution', () => {
  it('resolving an alert also marks it read and records who and when', async () => {
    const { svc, prisma } = build();
    await svc.resolveRootAlert(ALERT_ID, ROOT_ID, '  rotated the key  ');
    const arg = prisma.rootAlert.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: ALERT_ID });
    expect(arg.data.isResolved).toBe(true);
    expect(arg.data.isRead).toBe(true);
    expect(arg.data.resolvedById).toBe(ROOT_ID);
    expect(arg.data.resolvedAt).toBeInstanceOf(Date);
    expect(arg.data.resolutionNote).toBe('rotated the key');
  });

  it('stores no note when none or a blank one is given', async () => {
    const { svc, prisma } = build();
    await svc.resolveRootAlert(ALERT_ID, ROOT_ID, '   ');
    expect(prisma.rootAlert.update.mock.calls[0][0].data.resolutionNote).toBeNull();
  });

  it('refuses a note longer than 500 characters', async () => {
    const { svc, prisma } = build();
    await expect(svc.resolveRootAlert(ALERT_ID, ROOT_ID, 'x'.repeat(501))).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.rootAlert.update).not.toHaveBeenCalled();
  });

  it('reopening clears the resolution but leaves the alert read', async () => {
    const { svc, prisma } = build();
    await svc.reopenRootAlert(ALERT_ID);
    const data = prisma.rootAlert.update.mock.calls[0][0].data;
    expect(data).toEqual({ isResolved: false, resolvedAt: null, resolvedById: null, resolutionNote: null });
    expect('isRead' in data).toBe(false);
  });

  it('answers 404 for an unknown alert', async () => {
    const { svc, prisma } = build();
    prisma.rootAlert.update.mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 'P2025' }));
    await expect(svc.resolveRootAlert(ALERT_ID, ROOT_ID)).rejects.toBeInstanceOf(NotFoundException);
    prisma.rootAlert.update.mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 'P2025' }));
    await expect(svc.reopenRootAlert(ALERT_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resolve-all-read touches only read, open alerts', async () => {
    const { svc, prisma } = build();
    const out = await svc.resolveReadRootAlerts(ROOT_ID);
    expect(out).toEqual({ count: 2 });
    const arg = prisma.rootAlert.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ isRead: true, isResolved: false });
    expect(arg.data.isResolved).toBe(true);
    expect(arg.data.resolvedById).toBe(ROOT_ID);
  });

  it('filters the list by status, open by default', async () => {
    const { svc, prisma } = build();
    await svc.listRootAlerts(50);
    expect(prisma.rootAlert.findMany.mock.calls[0][0].where).toEqual({ isResolved: false });
    await svc.listRootAlerts(50, 'resolved');
    expect(prisma.rootAlert.findMany.mock.calls[1][0].where).toEqual({ isResolved: true });
    await svc.listRootAlerts(50, 'all');
    expect(prisma.rootAlert.findMany.mock.calls[2][0].where).toEqual({});
    expect(prisma.rootAlert.findMany.mock.calls[2][0].take).toBe(50);
  });

  it('names who resolved an alert', async () => {
    const { svc, prisma } = build();
    prisma.rootAlert.findMany.mockResolvedValueOnce([
      alertRow({ isResolved: true, isRead: true, resolvedById: ROOT_ID, resolvedAt: new Date() }),
    ]);
    prisma.user.findMany.mockResolvedValueOnce([{ id: ROOT_ID, email: 'r@x.y', firstName: 'Ro', lastName: 'Ot' }]);
    const [row] = await svc.listRootAlerts(10, 'resolved');
    expect(row.resolvedByDisplay).toBe('Ro Ot');
  });

  it('counts unread, open, resolved and open alerts per severity', async () => {
    const { svc, prisma } = build();
    prisma.rootAlert.count.mockImplementation(async ({ where }: any) => (where.isRead === false ? 3 : 7));
    prisma.rootAlert.groupBy.mockResolvedValueOnce([
      { severity: 'HIGH', _count: { _all: 4 } },
      { severity: 'CRITICAL', _count: { _all: 1 } },
    ]);
    const counts = await svc.rootAlertCounts();
    expect(counts).toEqual({ unread: 3, open: 5, resolved: 7, openBySeverity: { HIGH: 4, CRITICAL: 1 } });
    expect(prisma.rootAlert.groupBy.mock.calls[0][0].where).toEqual({ isResolved: false });
  });
});

describe('ObservabilityController root alerts', () => {
  function controller() {
    const observability = {
      listRootAlerts: jest.fn().mockResolvedValue([{ id: ALERT_ID }]),
      rootAlertCounts: jest.fn().mockResolvedValue({ unread: 1, open: 1, resolved: 0, openBySeverity: {} }),
      resolveRootAlert: jest.fn().mockResolvedValue({}),
      reopenRootAlert: jest.fn().mockResolvedValue({}),
      resolveReadRootAlerts: jest.fn().mockResolvedValue({ count: 0 }),
    };
    return { ctl: new ObservabilityController(observability as any, {} as any), observability };
  }

  it('keeps the plain array for clients that send no status (old dashboards during a rollout)', async () => {
    const { ctl, observability } = controller();
    const out = await ctl.listRootAlerts('20');
    expect(out).toEqual([{ id: ALERT_ID }]);
    expect(observability.listRootAlerts).toHaveBeenCalledWith(20, 'open');
  });

  it('returns items and counts when a status is given', async () => {
    const { ctl, observability } = controller();
    const out = await ctl.listRootAlerts('20', 'all');
    expect(out).toEqual({ items: [{ id: ALERT_ID }], counts: { unread: 1, open: 1, resolved: 0, openBySeverity: {} } });
    expect(observability.listRootAlerts).toHaveBeenCalledWith(20, 'all');
  });

  it('passes the caller as the resolver', async () => {
    const { ctl, observability } = controller();
    await ctl.resolveRootAlert(ALERT_ID, { sub: ROOT_ID } as any, { note: 'ok' });
    expect(observability.resolveRootAlert).toHaveBeenCalledWith(ALERT_ID, ROOT_ID, 'ok');
  });

  it.each(['listRootAlerts', 'markRootAlertRead', 'resolveRootAlert', 'reopenRootAlert', 'resolveReadRootAlerts'])(
    '%s requires canViewRootAlerts',
    (method) => {
      const handler = (ObservabilityController.prototype as any)[method];
      expect(Reflect.getMetadata(MANAGEMENT_PERMISSION_KEY, handler)).toBe('canViewRootAlerts');
    },
  );
});

describe('ManagementPermissionGuard on the resolve route', () => {
  function ctx(sub: string) {
    return {
      getHandler: () => ObservabilityController.prototype.resolveRootAlert,
      getClass: () => ObservabilityController,
      switchToHttp: () => ({ getRequest: () => ({ user: { sub } }) }),
    } as any;
  }

  function guard(role: string, canViewRootAlerts: boolean) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ role }) },
      rolePermission: { findUnique: jest.fn().mockResolvedValue({ canViewRootAlerts }) },
    };
    return new ManagementPermissionGuard(new Reflector(), prisma as any);
  }

  it('lets ROOT through', async () => {
    await expect(guard('ROOT', false).canActivate(ctx('r'))).resolves.toBe(true);
  });

  it('refuses a USER and an ADMIN without the permission', async () => {
    await expect(guard('USER', false).canActivate(ctx('u'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard('ADMIN', false).canActivate(ctx('a'))).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('audit of the resolve routes', () => {
  it('is logged like mark-read: a plain MEDIUM write on success, no domain event', () => {
    for (const p of [`/api/observability/root-alerts/${ALERT_ID}/resolve`, `/api/observability/root-alerts/${ALERT_ID}/reopen`]) {
      const c = classifyHttpAudit({ method: 'PATCH', path: p, success: true, statusCode: 200 });
      expect(c).toEqual({ severity: 'MEDIUM', event: null, resourceType: 'observability', resourceId: ALERT_ID });
    }
  });
});
