jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../sql/sql.service', () => ({ SqlService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { FlowsService, assertReadOnlyFlowQuery, normalizeFlowDefinition } from './flows.service';

/**
 * #165: "Run SQL (read-only)" — one read statement on the project's own database,
 * through the SQL editor's guard, in a READ ONLY transaction that is rolled back.
 */
describe('assertReadOnlyFlowQuery', () => {
  it('accepts one read statement', () => {
    expect(() => assertReadOnlyFlowQuery('SELECT count(*) FROM orders')).not.toThrow();
    expect(() => assertReadOnlyFlowQuery('WITH t AS (SELECT 1) SELECT * FROM t')).not.toThrow();
  });

  it.each([
    ['INSERT INTO orders VALUES (1)'],
    ['UPDATE orders SET total = 0'],
    ['SELECT 1; SELECT 2'],
    ['CREATE TABLE x (id int)'],
    [''],
  ])('refuses %p', (q) => {
    expect(() => assertReadOnlyFlowQuery(q)).toThrow(BadRequestException);
  });

  it('refuses what the SQL guard forbids even inside a read', () => {
    expect(() => assertReadOnlyFlowQuery("SELECT pg_read_file('/etc/passwd')")).toThrow(BadRequestException);
  });
});

describe('normalizeFlowDefinition for sql.read', () => {
  it('keeps only the query and continueOnError', () => {
    const out = normalizeFlowDefinition({
      name: 'count',
      trigger: { type: 'manual' },
      actions: [{ type: 'sql.read', query: ' SELECT 1 ', url: 'https://left.over', continueOnError: true } as any],
    });
    expect(out.actions).toEqual([{ type: 'sql.read', query: 'SELECT 1', continueOnError: true }]);
  });
});

describe('FlowsService sql.read step', () => {
  function build(execute: jest.Mock) {
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) },
      flowRun: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          projectId: 'p1',
          startedAt: null,
          flow: { actions: [{ type: 'sql.read', query: 'SELECT id FROM orders' }] },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    // Constructor order: prisma, queue, projects, entitlement, redis (optional), sql (optional).
    const svc = new FlowsService(prisma as any, {} as any, {} as any, {} as any, undefined, { execute } as any);
    return { svc, prisma };
  }

  it("runs read-only on the run's project and reports the rows", async () => {
    const execute = jest.fn().mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });
    const { svc, prisma } = build(execute);
    await svc.execute('r1');
    expect(execute).toHaveBeenCalledWith('p1', 'SELECT id FROM orders', undefined, { readOnly: true, limit: 100 });
    const last = prisma.flowRun.update.mock.calls.at(-1)[0].data;
    expect(last.status).toBe('success');
    expect(last.result[0]).toMatchObject({ type: 'sql.read', ok: true, detail: '2 row(s): [{"id":1},{"id":2}]' });
    expect(typeof last.result[0].durationMs).toBe('number');
  });

  it('fails the step with the database message', async () => {
    const execute = jest.fn().mockRejectedValue(new BadRequestException('relation "orders" does not exist'));
    const { svc, prisma } = build(execute);
    await expect(svc.execute('r1')).rejects.toThrow(/does not exist/);
    const last = prisma.flowRun.update.mock.calls.at(-1)[0].data;
    expect(last.status).toBe('failed');
    expect(last.result[0]).toMatchObject({ type: 'sql.read', ok: false });
  });
});
