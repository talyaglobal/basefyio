import { applySchemaDump, finalizeSchema, isDeferredStatement } from './relational-target';
import { filterSchemaObjects } from '../../projects/migration-table-selection.util';

/**
 * SEC-53: the sequence name comes from the source's catalogue. quote_ident leaves a single quote inside a
 * quoted identifier, so it must reach setval as a bound value, never inside a string literal.
 */
describe('finalizeSchema', () => {
  it('passes the sequence name to setval as a parameter', async () => {
    const seq = `public."evil'); drop table x; --_seq"`;
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        calls.push({ text, values });
        if (text.includes('relkind = \'S\'')) return { rows: [{ seq, tbl: 'public."t"', col: '"id"' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const progress: any = { warnings: [] };
    await finalizeSchema({ connect: async () => client as any }, progress, { log: jest.fn(), warn: jest.fn() });

    const setval = calls.find((c) => c.text.includes('setval'))!;
    expect(setval.text).toContain('setval($1::regclass');
    expect(setval.text).not.toContain(seq);
    expect(setval.text).not.toContain("'");
    expect(setval.values).toEqual([seq]);
    expect(client.release).toHaveBeenCalled();
  });
});

describe('constraint comments', () => {
  const fk = 'ALTER TABLE ONLY public.t2\n    ADD CONSTRAINT t2_p_fkey FOREIGN KEY (p) REFERENCES public.profiles(id) NOT VALID;';
  const comment = "COMMENT ON CONSTRAINT t2_p_fkey ON public.t2 IS 'owner';";
  const dump = ['CREATE TABLE public.t2 (id integer, p uuid);', fk, comment].join('\n');
  const logger = { log: jest.fn(), warn: jest.fn() };
  const progress = () => ({
    database: { tables: 0, rows: 0, failedTables: [] },
    auth: { users: 0, skipped: 0 },
    storage: { buckets: 0, objects: 0 },
    warnings: [],
  });

  it('are held back with the foreign keys, after them', async () => {
    expect(isDeferredStatement(comment)).toBe(true);
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const result = await applySchemaDump({ connect: async () => client as any }, dump, progress(), { logger });
    expect(result.deferred).toEqual([fk, comment]);
  });

  it('go with a foreign key left out by choice', async () => {
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const result = await applySchemaDump({ connect: async () => client as any }, dump, progress(), {
      logger,
      filter: (st) => filterSchemaObjects(st, { includeIndexes: true, includeForeignKeys: false }).kept,
    });
    expect(result.deferred).toEqual([]);
  });
});
