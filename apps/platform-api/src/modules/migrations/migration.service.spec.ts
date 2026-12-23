import { MigrationService } from './migration.service';
import { diffDataModels } from './migration-diff';

const col = (name: string, type = 'text') => ({ name, originalName: name, type, nullable: true, sampleValues: [] });
const table = (name: string, ...columns: any[]) => ({ name, label: name, columns });
const model = (...tables: any[]): any => ({ tables });

/** What the JSON column gives back: other key order, no undefined values. */
const stored = (v: any): any =>
  Array.isArray(v) ? v.map(stored)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).reverse().map(([k, x]) => [k, stored(x)]))
      : v;

function world(from: any, to: any, o: { run?: any; claimed?: number; member?: boolean } = {}) {
  const blueprint = { id: 'b1', projectId: 'p1', generatedDataModel: from, dataModel: to };
  const run = { id: 'r1', blueprintId: 'b1', projectId: 'p1', status: 'PENDING', plan: stored(diffDataModels(from ?? model(), to)), ...o.run };
  const prisma: any = {
    migrationRun: {
      create: jest.fn(async ({ data }: any) => data),
      findUnique: jest.fn(async ({ where }: any) => (where.id === 'r1' ? run : null)),
      update: jest.fn(async ({ data }: any) => ({ ...run, ...data })),
      updateMany: jest.fn(async () => ({ count: o.claimed ?? 1 })),
    },
    blueprint: { update: jest.fn() },
  };
  const blueprints: any = { get: jest.fn(async () => { if (o.member === false) throw Object.assign(new Error('no'), { status: 403 }); return blueprint; }) };
  const collections: any = { createRelationalTable: jest.fn(async () => ({ created: true })), runStatements: jest.fn(async (_p: string, s: string[]) => ({ applied: s.length })) };
  return { service: new MigrationService(prisma, blueprints, collections), prisma, blueprint, collections };
}
const untouched = (w: ReturnType<typeof world>) => {
  expect(w.collections.createRelationalTable).not.toHaveBeenCalled();
  expect(w.collections.runStatements).not.toHaveBeenCalled();
  expect(w.prisma.blueprint.update).not.toHaveBeenCalled();
};

const v1 = model(table('users', col('email')));
const v2 = model(table('users', col('email'), col('age', 'integer')), table('orders', col('total', 'numeric')));

it('creates the new tables, runs the statements and records the model it applied', async () => {
  const w = world(v1, v2);
  await expect(w.service.apply('r1', false, 'u1')).resolves.toMatchObject({ status: 'APPLIED', appliedCount: 2 });
  expect(w.collections.createRelationalTable).toHaveBeenCalledWith('p1', 'orders', [{ name: 'total', type: 'NUMERIC', nullable: true }], 'u1', undefined);
  expect(w.collections.runStatements).toHaveBeenCalledWith('p1', ['ALTER TABLE "public"."users" ADD COLUMN "age" INTEGER'], 'u1');
  expect(w.prisma.blueprint.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { generatedDataModel: v2 } });
});

it('refuses a plan the model has moved on from, instead of losing the later change', async () => {
  const w = world(v1, v2);
  w.blueprint.dataModel = model(table('users', col('email'), col('age', 'integer'), col('city')), v2.tables[1]);
  await expect(w.service.apply('r1', true, 'u1')).rejects.toMatchObject({ status: 409 });
  untouched(w);
});

it('refuses an older plan after a newer one was applied', async () => {
  const w = world(v1, v2);
  w.blueprint.generatedDataModel = v2;
  await expect(w.service.apply('r1', true, 'u1')).rejects.toMatchObject({ status: 409 });
  untouched(w);
});

it('applies a plan once when two requests come together', async () => {
  const w = world(v1, v2, { claimed: 0 });
  await expect(w.service.apply('r1', false, 'u1')).rejects.toMatchObject({ status: 409 });
  untouched(w);
  expect(w.prisma.migrationRun.update).not.toHaveBeenCalled();
});

it('drops nothing without force', async () => {
  const w = world(v2, v1);
  await expect(w.service.apply('r1', false, 'u1')).rejects.toMatchObject({ status: 403 });
  untouched(w);
  await expect(w.service.apply('r1', true, 'u1')).resolves.toMatchObject({ status: 'APPLIED' });
});

it('keeps the old snapshot when the database refuses, so the next plan still has the change', async () => {
  const w = world(v1, v2);
  w.collections.runStatements.mockRejectedValue(new Error('Migration failed: x'));
  await expect(w.service.apply('r1', false, 'u1')).rejects.toThrow('Migration failed');
  expect(w.prisma.blueprint.update).not.toHaveBeenCalled();
  expect(w.prisma.migrationRun.update).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { status: 'FAILED', appliedAt: null, error: 'Migration failed: x' } });
});

it.each([['APPLIED', 400], ['FAILED', 400]])('does not run a %s plan again', async (status, code) => {
  const w = world(v1, v2, { run: { status } });
  await expect(w.service.apply('r1', true, 'u1')).rejects.toMatchObject({ status: code });
  untouched(w);
});

it('is closed to strangers and unknown ids', async () => {
  const w = world(v1, v2, { member: false });
  await expect(w.service.apply('r1', true, 'u2')).rejects.toMatchObject({ status: 403 });
  await expect(w.service.plan('b1', 'u2')).rejects.toMatchObject({ status: 403 });
  await expect(w.service.get('r9', 'u1')).rejects.toMatchObject({ status: 404 });
  untouched(w);
});

it('plans from nothing for a first generation and needs a project', async () => {
  const w = world(null, v1);
  await expect(w.service.plan('b1', 'u1')).resolves.toMatchObject({ projectId: 'p1', status: 'PENDING', plan: { hasDestructive: false } });
  (w.blueprint as any).projectId = null;
  await expect(w.service.plan('b1', 'u1')).rejects.toMatchObject({ status: 400 });
});
