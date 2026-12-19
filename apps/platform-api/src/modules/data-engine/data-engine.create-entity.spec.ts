jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DataEngineService, normalizeValidationRule } from './data-engine.service';

/** #173: creating an entity writes nothing when it fails, and a duplicate name is 409. */
function build(txImpl?: (fn: any) => Promise<unknown>) {
  const tx = {
    entityDefinition: { create: jest.fn(async () => ({ id: 'e1' })) },
    entitySchemaVersion: { create: jest.fn(async () => ({})) },
    dataEngineOutbox: { create: jest.fn(async () => ({})) },
  };
  const prisma = { $transaction: jest.fn(txImpl ?? (async (fn: any) => fn(tx))) };
  const svc = new DataEngineService({ get: () => undefined } as any, prisma as any);
  return { svc, prisma, tx };
}

describe('DataEngineService.createEntityDefinition', () => {
  it('creates the entity, its schema version and the outbox event in one transaction', async () => {
    const { svc, prisma, tx } = build();
    await svc.createEntityDefinition('p1', { logicalName: 'note', displayName: 'Note', fields: [] });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.entityDefinition.create).toHaveBeenCalled();
    expect(tx.entitySchemaVersion.create).toHaveBeenCalled();
    expect(tx.dataEngineOutbox.create).toHaveBeenCalled();
  });

  it('refuses a field starting with "_" with 422 and writes nothing (AZ-14)', async () => {
    const { svc, prisma } = build();
    const bad = { name: '_bad', kind: 'scalar', type: 'text', validationRules: [] };
    const err: any = await svc.createEntityDefinition('p1', { logicalName: 'n', displayName: 'N', fields: [bad] }).catch((e) => e);
    expect(err.getStatus()).toBe(422);
    expect(err.message).toContain('fields[0].name may not start with "_"');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts a missing field list as empty', async () => {
    const { svc, tx } = build();
    await svc.createEntityDefinition('p1', { logicalName: 'note', displayName: 'Note' } as any);
    expect((tx.entityDefinition.create.mock.calls as any)[0][0].data.fields).toEqual([]);
  });

  it('refuses a field list that is not an array before writing anything', async () => {
    const { svc, prisma } = build();
    await expect(svc.createEntityDefinition('p1', { logicalName: 'n', displayName: 'N', fields: 'x' as any })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('names the field and the missing key when validationRules is absent, and writes nothing', async () => {
    const { svc, prisma } = build();
    const bad = { id: '1', name: 'title', displayName: 'Title', kind: 'scalar', type: 'text', required: false, unique: false, indexed: false };
    const err: any = await svc.createEntityDefinition('p1', { logicalName: 'n', displayName: 'N', fields: [bad] }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe('fields[0].validationRules is required (an array; use [] for none)');
    const nested: any = await svc
      .createEntityDefinition('p1', { logicalName: 'n', displayName: 'N', fields: [{ name: 'o', kind: 'object', validationRules: [], children: [bad] }] })
      .catch((e) => e);
    expect(nested.message).toContain('fields[0].children[0].validationRules is required');
    const noName: any = await svc.createEntityDefinition('p1', { logicalName: 'n', displayName: 'N', fields: [{ validationRules: [] }] }).catch((e) => e);
    expect(noName.message).toContain('fields[0].name is required');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts a complete field definition', async () => {
    const { svc, prisma } = build();
    await svc.createEntityDefinition('p1', {
      logicalName: 'n', displayName: 'N',
      fields: [{ id: '1', name: 'title', displayName: 'Title', kind: 'scalar', type: 'text', required: true, unique: false, indexed: false, validationRules: [{ id: 'r1', type: 'minLength', config: { value: 3 } }] }],
    });
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('stores the short rule forms as { type, config } so the rule is enforced (#447)', async () => {
    const { svc, tx } = build() as any;
    const short = { ruleType: 'maxLength', value: 5 };
    const params = { type: 'minLength', params: { value: 2 } };
    await svc.createEntityDefinition('p1', {
      logicalName: 'n', displayName: 'N',
      fields: [{ name: 'title', kind: 'scalar', type: 'text', validationRules: [short, params] }],
    });
    expect(short).toEqual({ id: 'vr_maxLength', type: 'maxLength', config: { value: 5 } });
    expect(params).toEqual({ id: 'vr_minLength', type: 'minLength', config: { value: 2 } });
    const { compileFieldsToJsonSchema } = await import('@basefyio/data-engine');
    const schema: any = compileFieldsToJsonSchema([{ name: 'title', kind: 'scalar', type: 'text', validationRules: [short, params] }] as any);
    expect(JSON.stringify(schema)).toContain('"maxLength":5');
    expect(tx).toBeDefined();
  });

  it('refuses a rule the engine would not apply, naming it, instead of an internal error (#447)', () => {
    const at = 'fields[0].validationRules[0]';
    expect(() => normalizeValidationRule({ type: 'maxLength' }, at)).toThrow(/config\.value must be a whole number/);
    expect(() => normalizeValidationRule({ type: 'maxLen', config: { value: 5 } }, at)).toThrow(/type must be one of/);
    expect(() => normalizeValidationRule({ type: 'regex', config: { pattern: '(' } }, at)).toThrow(/not a valid regular expression/);
    expect(() => normalizeValidationRule('maxLength', at)).toThrow(BadRequestException);
    const ok = { id: 'r1', type: 'maxValue', config: { value: 10 }, errorMessage: 'too big' };
    normalizeValidationRule(ok, at);
    expect(ok).toEqual({ id: 'r1', type: 'maxValue', config: { value: 10 }, errorMessage: 'too big' });
  });

  it('answers 409 for a name that already exists', async () => {
    const { svc } = build(async () => {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    });
    await expect(svc.createEntityDefinition('p1', { logicalName: 'note', displayName: 'Note', fields: [] })).rejects.toBeInstanceOf(ConflictException);
  });
});
