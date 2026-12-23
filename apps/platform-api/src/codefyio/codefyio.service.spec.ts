// Stub the heavy product services (their import chain pulls in the ESM-only
// @keycloak/keycloak-admin-client). We inject our own mocks into CodefyioService
// anyway, so the real classes are never needed here.
jest.mock('../modules/projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../modules/projects/collection.service', () => ({ CollectionService: class {} }));
jest.mock('../modules/sql/sql.service', () => ({ SqlService: class {} }));
jest.mock('../modules/realtime-data/realtime-data.service', () => ({ RealtimeDataService: class {} }));

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { CodefyioService } from './codefyio.service';
import { CodefyioJwtService } from './codefyio-jwt.service';

const CFG: Record<string, unknown> = {
  'codefyio.jwtSecret': 'test-secret',
  'codefyio.audience': 'codefyio',
  'codefyio.sessionSecret': 'sess-secret',
  'codefyio.sessionTtlSeconds': 3600,
};
const config = { get: (k: string) => CFG[k] } as any;

const signCodefyio = (secret = 'test-secret') =>
  jwt.sign({ sub: 'cf-1', email: 'user@example.com' }, secret, {
    audience: 'codefyio',
    expiresIn: 3600,
  });

function makeService() {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: 'u1', activeTeamId: 't1' }) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ teamId: 't1' }), findFirst: jest.fn().mockResolvedValue({ teamId: 't1' }) },
    $queryRaw: jest.fn().mockResolvedValue([{ ok: 1 }]),
  } as any;
  const projects = {
    findAll: jest.fn().mockResolvedValue([
      { id: 'p1', name: 'Proj 1', slug: 'proj-1', status: 'ACTIVE', databaseType: 'RELATIONAL' },
    ]),
    findOne: jest.fn().mockResolvedValue({ id: 'p1', name: 'Proj 1', status: 'ACTIVE', databaseType: 'RELATIONAL' }),
  } as any;
  const collections = { listCollections: jest.fn().mockResolvedValue([{ name: 'users', documentCount: 3 }]) } as any;
  const sql = { execute: jest.fn().mockResolvedValue({ rows: [{ n: 1 }], rowCount: 1 }) } as any;
  const realtime = {
    listBindings: jest.fn().mockResolvedValue([{ kind: 'table', entity: 'orders' }]),
    setBinding: jest.fn().mockResolvedValue({ kind: 'table', entity: 'orders', enabled: true }),
  } as any;
  const jwtSvc = new CodefyioJwtService(config);
  const service = new CodefyioService(prisma, jwtSvc, projects, collections, sql, realtime);
  return { service, jwtSvc, prisma, projects, collections, sql, realtime };
}

const SESSION = { userId: 'u1', teamId: 't1', email: 'user@example.com' };

const P1 = '11111111-1111-4111-8111-111111111111';

describe('CodefyioService', () => {
  it('exchanges a valid Codefyio token for a working session', async () => {
    const { service, jwtSvc } = makeService();
    const r = await service.exchange(signCodefyio());
    expect(r.account).toBe('user@example.com');
    expect(r.accessToken).toBeTruthy();
    expect(jwtSvc.verifySession(r.accessToken)).toMatchObject({ userId: 'u1', teamId: 't1' });
  });

  it('rejects a tampered / forged Codefyio token', async () => {
    const { service } = makeService();
    await expect(service.exchange(signCodefyio('wrong-secret'))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('reports ok status', async () => {
    const { service } = makeService();
    expect(await service.getStatus()).toEqual({ status: 'ok' });
  });

  it('lists projects as resources', async () => {
    const { service } = makeService();
    const r = await service.listResources(SESSION);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ id: 'p1', kind: 'project' });
  });

  it('refuses a resourceId that is not a plain project id (an operator object, SEC-1218-24)', async () => {
    const { service, projects } = makeService();
    for (const bad of [{ in: [P1, 'x'] }, ['a'], 'not-a-uuid']) {
      const r = await service.executeAction(SESSION, { action: 'project.status', resourceId: bad as any });
      expect(r.ok).toBe(false);
    }
    expect(projects.findOne).not.toHaveBeenCalled();
  });

  it('executes a whitelisted action (sql.run) against the project', async () => {
    const { service, sql } = makeService();
    const r = await service.executeAction(SESSION, {
      action: 'sql.run',
      resourceId: P1,
      params: { query: 'select 1' },
    });
    expect(r.ok).toBe(true);
    expect(sql.execute).toHaveBeenCalledWith(P1, 'select 1', 'u1');
  });

  it('toggles a realtime binding (realtime.set) after verifying project ownership', async () => {
    const { service, realtime, projects } = makeService();
    const r = await service.executeAction(SESSION, {
      action: 'realtime.set',
      resourceId: P1,
      params: { kind: 'table', entity: 'orders', enabled: true },
    });
    expect(r.ok).toBe(true);
    expect(projects.findOne).toHaveBeenCalledWith(P1, 'u1');
    expect(realtime.setBinding).toHaveBeenCalledWith(P1, 'table', 'orders', true);
  });

  it('validates realtime.set params (bad kind → not ok)', async () => {
    const { service } = makeService();
    const r = await service.executeAction(SESSION, {
      action: 'realtime.set',
      resourceId: P1,
      params: { kind: 'bogus', entity: 'orders', enabled: true },
    });
    expect(r.ok).toBe(false);
  });

  it('rejects an action not on the manifest allow-list', async () => {
    const { service } = makeService();
    await expect(
      service.executeAction(SESSION, { action: 'db.drop', resourceId: P1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
