jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
import { DataEngineService } from './data-engine.service';

const field = (name: string, extra: Record<string, unknown> = {}) => ({
  id: name, name, displayName: name, kind: 'scalar', type: 'text', required: false, unique: false, indexed: false,
  validationRules: [], ...extra,
});

function build(updated = 1) {
  const def = { id: 'e1', schemaVersion: 2, fields: [field('title', { required: true })] };
  const tx = {
    entityDefinition: { updateMany: jest.fn(async (_: any) => ({ count: updated })) },
    entitySchemaVersion: { create: jest.fn(async (_: any) => ({})) },
    dataEngineOutbox: { create: jest.fn(async (_: any) => ({})) },
  };
  const findUnique = jest.fn(async ({ where }: any) =>
    where.projectId_logicalName.projectId === 'p1' ? def : null,
  );
  const prisma = { entityDefinition: { findUnique }, $transaction: jest.fn(async (fn: any) => fn(tx)) };
  const svc = new DataEngineService({ get: () => undefined } as any, prisma as any);
  return { svc, tx, prisma };
}

describe('DataEngineService.addEntityFields (#175)', () => {
  it('appends the fields as the next schema version', async () => {
    const { svc, tx } = build();
    await svc.addEntityFields('p1', 'note', [field('body')], 'u1');
    const write = tx.entityDefinition.updateMany.mock.calls[0][0];
    expect(write.where).toEqual({ id: 'e1', schemaVersion: 2 });
    expect(write.data.schemaVersion).toBe(3);
    expect(write.data.fields.map((f: any) => f.name)).toEqual(['title', 'body']);
    expect(tx.entitySchemaVersion.create.mock.calls[0][0].data).toMatchObject({ version: 3, createdBy: 'u1' });
  });

  it.each([
    ['an existing name', [field('title')], 'already exists'],
    ['a repeated name', [field('a'), field('a')], 'already exists'],
    ['a required field', [field('a', { required: true })], 'cannot be required'],
    ['a required rule', [field('a', { validationRules: [{ type: 'required' }] })], 'cannot be required'],
    ['a required child', [field('a', { kind: 'object', children: [field('b', { required: true })] })], 'cannot be required'],
    ['a reserved name', [field('_id')], 'may not start with'],
    ['an empty list', [], 'non-empty array'],
  ])('refuses %s and writes nothing', async (_label, fields, message) => {
    const { svc, prisma } = build();
    await expect(svc.addEntityFields('p1', 'note', fields)).rejects.toThrow(message);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a field starting with "_" with 422 (reserved for the system)', async () => {
    const { svc, prisma } = build();
    const err: any = await svc.addEntityFields('p1', 'note', [field('_bad')]).catch((e) => e);
    expect(err.getStatus()).toBe(422);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not find another project's entity", async () => {
    await expect(build().svc.addEntityFields('p2', 'note', [field('a')])).rejects.toThrow('not found');
  });

  it('is a conflict when the entity changed meanwhile', async () => {
    const { svc, tx } = build(0);
    await expect(svc.addEntityFields('p1', 'note', [field('a')])).rejects.toThrow('changed while adding');
    expect(tx.entitySchemaVersion.create).not.toHaveBeenCalled();
  });
});
