import { finalizeSchema } from './relational-target';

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
