import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { RootConsoleController } from './root-console.controller';
import { TestLabService, readSuites } from './test-lab.service';

const suite = {
  id: 'api-security', title: 'API security', kind: 'security', status: 'failed', durationMs: 12, passed: 3, failed: 1, skipped: 0,
  failures: [{ name: 'a', message: 'boom' }], flaky: [{ name: 'b', message: 'slow' }],
};

describe('TestLabService', () => {
  const run = { id: 'r1', label: 'Run', suites: [suite] };
  const prisma = {
    testRun: { findMany: jest.fn().mockResolvedValue([run]), findUnique: jest.fn() },
    testCase: { findMany: jest.fn().mockResolvedValue([{ id: 'SEC-01' }]) },
  };
  const service = new TestLabService(prisma as any);

  it('lists runs without failure texts, with the number of flaky tests', async () => {
    const out = await service.overview();
    expect(out.cases).toEqual([{ id: 'SEC-01' }]);
    expect(out.runs[0].suites[0]).toMatchObject({ id: 'api-security', failed: 1, flakyCount: 1 });
    expect(out.runs[0].suites[0]).not.toHaveProperty('failures');
    expect(prisma.testRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }));
  });

  it('returns one run with its failures, and 404 for an unknown one', async () => {
    prisma.testRun.findUnique.mockResolvedValueOnce(run).mockResolvedValueOnce(null);
    expect((await service.run('r1')).suites[0].failures).toEqual([{ name: 'a', message: 'boom' }]);
    await expect(service.run('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads malformed stored suites without throwing, and never as a pass', () => {
    expect(readSuites(null)).toEqual([]);
    expect(readSuites([null, { id: 'x' }])).toEqual([
      { id: 'x', title: 'x', kind: 'other', status: 'failed', durationMs: 0, passed: 0, failed: 0, skipped: 0, failures: [], flaky: [] },
    ]);
  });

  it('is only reachable by a signed-in root user', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RootConsoleController)).toEqual([JwtAuthGuard, RootRoleGuard]);
    for (const m of ['tests', 'testRun'] as const)
      expect(Reflect.getMetadata(GUARDS_METADATA, RootConsoleController.prototype[m])).toBeUndefined();
  });
});
