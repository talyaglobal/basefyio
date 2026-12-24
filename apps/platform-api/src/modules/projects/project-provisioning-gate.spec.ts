import { ConflictException } from '@nestjs/common';
import {
  ProjectProvisioningGateInterceptor,
  isOpenDuringSetup,
  provisioningGateRefusal,
  targetProjectId,
} from './project-provisioning-gate';

const ID = '0b6f6c1e-8a4e-4d7a-9a51-0e7e3e0f8c11';

describe('provisioning gate (#331)', () => {
  it('finds the project from the param or the path', () => {
    expect(targetProjectId({ projectId: 'p1' }, '/api/storage/x')).toBe('p1');
    expect(targetProjectId({ id: ID }, `/api/projects/${ID}/tables?x=1`)).toBe(ID);
    expect(targetProjectId({}, '/api/projects/all')).toBeNull();
    expect(targetProjectId(undefined, '/api/teams/1')).toBeNull();
  });

  it('keeps the read, status, retry, delete and activity routes open', () => {
    expect(isOpenDuringSetup('GET', `/api/projects/${ID}`)).toBe(true);
    expect(isOpenDuringSetup('GET', `/api/projects/${ID}/provisioning`)).toBe(true);
    expect(isOpenDuringSetup('POST', `/api/projects/${ID}/provisioning/retry`)).toBe(true);
    expect(isOpenDuringSetup('DELETE', `/api/projects/${ID}`)).toBe(true);
    expect(isOpenDuringSetup('GET', `/api/projects/${ID}/activity?page=1`)).toBe(true);
    expect(isOpenDuringSetup('PATCH', `/api/projects/${ID}`)).toBe(false);
    expect(isOpenDuringSetup('GET', `/api/projects/${ID}/connect`)).toBe(false);
  });

  it('refuses other routes with 409 codes while PROVISIONING or FAILED, never otherwise', () => {
    expect(provisioningGateRefusal('PROVISIONING', 'GET', `/api/projects/${ID}/connect`)).toMatchObject({ code: 'PROJECT_PROVISIONING', details: { action: 'use' } });
    expect(provisioningGateRefusal('FAILED', 'POST', `/api/projects/${ID}/sql`)).toMatchObject({ code: 'PROJECT_PROVISIONING_FAILED' });
    for (const s of ['ACTIVE', 'PAUSED', 'DEACTIVATED', 'DELETED', null]) {
      expect(provisioningGateRefusal(s, 'GET', `/api/projects/${ID}/connect`)).toBeNull();
    }
  });

  function ctx(path: string, method = 'GET', params: any = {}) {
    const request = { originalUrl: path, method, params };
    return { getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) } as any;
  }
  const next = { handle: jest.fn(() => 'passed' as any) };

  it('answers 409 for a project being set up and caches only ready projects', async () => {
    const findUnique = jest.fn(async () => ({ status: 'PROVISIONING' }));
    const gate = new ProjectProvisioningGateInterceptor({ project: { findUnique } } as any);
    await expect(gate.intercept(ctx(`/api/projects/${ID}/tables`), next)).rejects.toBeInstanceOf(ConflictException);
    await expect(gate.intercept(ctx(`/api/projects/${ID}/tables`), next)).rejects.toBeInstanceOf(ConflictException);
    expect(findUnique).toHaveBeenCalledTimes(2);
    findUnique.mockResolvedValue({ status: 'ACTIVE' });
    await expect(gate.intercept(ctx(`/api/projects/${ID}/tables`), next)).resolves.toBe('passed');
    await expect(gate.intercept(ctx(`/api/projects/${ID}/tables`), next)).resolves.toBe('passed');
    expect(findUnique).toHaveBeenCalledTimes(3);
  });

  it('lets requests through when the lookup fails or the route is not a project route', async () => {
    const findUnique = jest.fn(async () => {
      throw new Error('db down');
    });
    const gate = new ProjectProvisioningGateInterceptor({ project: { findUnique } } as any);
    await expect(gate.intercept(ctx(`/api/projects/${ID}/tables`), next)).resolves.toBe('passed');
    await expect(gate.intercept(ctx('/api/teams'), next)).resolves.toBe('passed');
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
