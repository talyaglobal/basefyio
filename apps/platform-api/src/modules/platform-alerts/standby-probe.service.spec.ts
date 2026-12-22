jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
import { StandbyProbeService, standbyProblems } from './standby-probe.service';

/** #229: the standby is watched; two failing checks raise a critical alert. */
describe('standbyProblems', () => {
  const ok = { slot_name: 'bf_standby_1', active: true, wal_status: 'reserved', retained_bytes: '1024' };
  it('is quiet for a connected slot that keeps up', () => {
    expect(standbyProblems(['bf_standby_1'], [ok])).toEqual([]);
  });
  it('names a missing, disconnected, lost or lagging slot', () => {
    expect(standbyProblems(['bf_standby_1'], [])).toEqual(['bf_standby_1: replication slot is missing']);
    expect(standbyProblems(['bf_standby_1'], [{ ...ok, active: false }])[0]).toContain('not connected');
    expect(standbyProblems(['bf_standby_1'], [{ ...ok, wal_status: 'lost' }])[0]).toContain('rebuilt');
    expect(standbyProblems(['bf_standby_1'], [{ ...ok, retained_bytes: String(9 * 1024 ** 3) }])[0]).toContain('9.0 GB');
  });
  it('accepts either name of a standby whose slot is renamed by a failover', () => {
    const either = ['_cnpg_pg_1|_cnpg_pg_2'];
    const one = { ...ok, slot_name: '_cnpg_pg_1' };
    const two = { ...ok, slot_name: '_cnpg_pg_2' };
    expect(standbyProblems(either, [one])).toEqual([]);
    expect(standbyProblems(either, [two])).toEqual([]);
    // A leftover slot of the former standby does not hide the connected one.
    expect(standbyProblems(either, [{ ...one, active: false }, two])).toEqual([]);
    expect(standbyProblems(either, [{ ...one, active: false }])[0]).toContain('not connected');
    expect(standbyProblems(either, [ok])[0]).toContain('slot is missing');
  });
});

describe('StandbyProbeService', () => {
  function build(rows: unknown[], slots = 'bf_standby_1') {
    const prisma = { $queryRaw: jest.fn(async () => rows) };
    const alerts = { raise: jest.fn(async () => undefined), resolve: jest.fn(async () => ({ resolved: 0 })) };
    const svc = new StandbyProbeService(prisma as any, { get: () => slots } as any, alerts as any);
    return { svc, prisma, alerts };
  }
  it('checks nothing without PG_STANDBY_SLOTS', async () => {
    const { svc, prisma } = build([], '');
    expect(await svc.run()).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it('reads a name with alternatives from PG_STANDBY_SLOTS', async () => {
    const row = { slot_name: '_cnpg_pg_1', active: false, wal_status: 'reserved', retained_bytes: '0' };
    expect(await build([row], '_cnpg_pg_1|_cnpg_pg_2').svc.run()).toHaveLength(1);
    expect(await build([{ ...row, active: true }], '_cnpg_pg_1|_cnpg_pg_2').svc.run()).toEqual([]);
  });
  it('alerts on the second failing run, not the first', async () => {
    const { svc, alerts } = build([{ slot_name: 'bf_standby_1', active: false, wal_status: 'reserved', retained_bytes: '0' }]);
    await svc.run();
    expect(alerts.raise).not.toHaveBeenCalled();
    await svc.run();
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pg_standby_unhealthy', severity: 'critical' }));
    expect(alerts.resolve).not.toHaveBeenCalled();
  });
  it('resolves the alert once the standby is healthy again', async () => {
    const { svc, alerts } = build([{ slot_name: 'bf_standby_1', active: true, wal_status: 'reserved', retained_bytes: '0' }]);
    await svc.run();
    expect(alerts.resolve).toHaveBeenCalledWith('pg_standby_unhealthy');
  });
});
