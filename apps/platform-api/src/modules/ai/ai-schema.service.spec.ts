import {
  AI_SCHEMA_MAX_CHARS,
  AiSchemaService,
  formatSchema,
  readSchemaCatalog,
  SchemaCatalog,
} from './ai-schema.service';

function catalog(tableCount = 1): SchemaCatalog {
  const tables = Array.from({ length: tableCount }, (_, i) => ({
    oid: String(1000 + i),
    schema: 'public',
    name: i === 0 ? 'notes' : `table_${i}`,
    kind: 'r',
    rls: i === 0,
    force_rls: false,
  }));
  const columns = tables.flatMap((t) => [
    { oid: t.oid, name: 'id', type: 'uuid', not_null: true, default_expr: 'gen_random_uuid()', identity: '', generated: '' },
    { oid: t.oid, name: 'user_id', type: 'uuid', not_null: true, default_expr: null, identity: '', generated: '' },
    { oid: t.oid, name: 'title', type: 'character varying(200)', not_null: false, default_expr: null, identity: '', generated: '' },
  ]);
  return {
    tables,
    columns,
    constraints: [
      { oid: '1000', type: 'p', name: 'notes_pkey', def: 'PRIMARY KEY (id)' },
      { oid: '1000', type: 'f', name: 'notes_user_fk', def: 'FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE' },
    ],
    indexes: [{ oid: '1000', name: 'notes_user_idx', def: 'CREATE INDEX notes_user_idx ON public.notes USING btree (user_id)' }],
    policies: [
      {
        oid: '1000',
        name: 'own rows',
        cmd: 'ALL',
        permissive: true,
        roles: 'authenticated',
        using_expr: '(auth.uid() = (user_id)::text)',
        check_expr: '(auth.uid() = (user_id)::text)',
      },
    ],
  };
}

describe('formatSchema', () => {
  it('describes tables, typed columns, keys, indexes, RLS and policies', () => {
    const { text, tables, truncated } = formatSchema(catalog(2));
    expect(tables).toEqual(['public.notes', 'public.table_1']);
    expect(truncated).toBe(false);
    expect(text).toContain('public.notes [RLS on]');
    expect(text).toContain('id uuid not null default gen_random_uuid()');
    expect(text).toContain('title character varying(200)');
    expect(text).toContain('PRIMARY KEY (id)');
    expect(text).toContain('FK (user_id) -> public.profiles(id) ON DELETE CASCADE');
    expect(text).toContain('notes_user_idx btree (user_id)');
    expect(text).toContain('"own rows" ALL to authenticated USING ((auth.uid() = (user_id)::text))');
    expect(text).toContain('public.table_1 [RLS off]');
  });

  it('says so when the database has no tables', () => {
    const r = formatSchema({ tables: [], columns: [], constraints: [], indexes: [], policies: [] });
    expect(r.tables).toEqual([]);
    expect(r.text).toMatch(/no tables/);
  });

  it('keeps under the size cap and still names every table it cut', () => {
    const r = formatSchema(catalog(400));
    expect(r.truncated).toBe(true);
    expect(r.tables).toHaveLength(400);
    // Cap plus the bounded list of names that did not fit.
    expect(r.text.length).toBeLessThan(AI_SCHEMA_MAX_CHARS + 1_700);
    expect(r.text).toMatch(/more table\(s\), detail not shown: public\.table_\d+/);
  });

  it('honours a smaller cap', () => {
    const r = formatSchema(catalog(20), 600);
    expect(r.truncated).toBe(true);
    expect(r.text.split('\n')[0]).toContain('public.notes');
  });
});

describe('readSchemaCatalog', () => {
  it('reads in a READ ONLY transaction that is always rolled back', async () => {
    const sent: string[] = [];
    const client: any = {
      query: jest.fn(async (text: string) => {
        sent.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
        if (/FROM pg_catalog.pg_class c\s+JOIN/.test(text)) {
          return { rows: [{ oid: '1', schema: 'public', name: 't', kind: 'r', rls: false, force_rls: false }] };
        }
        return { rows: [] };
      }),
    };
    const cat = await readSchemaCatalog(client);
    expect(cat.tables).toHaveLength(1);
    expect(sent[0]).toBe('BEGIN READ ONLY');
    expect(sent[sent.length - 1]).toBe('ROLLBACK');
    expect(sent.some((s) => /COMMIT/i.test(s))).toBe(false);
  });

  it('rolls back when a catalog query fails', async () => {
    const sent: string[] = [];
    const client: any = {
      query: jest.fn(async (text: string) => {
        sent.push(text.trim());
        if (/pg_catalog.pg_class c/.test(text)) throw new Error('timeout');
        return { rows: [] };
      }),
    };
    await expect(readSchemaCatalog(client)).rejects.toThrow('timeout');
    expect(sent[sent.length - 1]).toBe('ROLLBACK');
  });
});

describe('AiSchemaService', () => {
  it('returns null (so the chat falls back to the client list) when the database cannot be read', async () => {
    const db: any = { withProjectDb: jest.fn().mockRejectedValue(new Error('Project not found')) };
    const svc = new AiSchemaService(db);
    await expect(svc.describe('p1', 'u1')).resolves.toBeNull();
  });

  it('caches a read briefly per project and user', async () => {
    const db: any = { withProjectDb: jest.fn().mockResolvedValue(catalog(1)) };
    const svc = new AiSchemaService(db);
    const a = await svc.describe('p1', 'u1');
    const b = await svc.describe('p1', 'u1');
    expect(a?.tables).toEqual(['public.notes']);
    expect(b).toBe(a);
    expect(db.withProjectDb).toHaveBeenCalledTimes(1);
    expect(db.withProjectDb).toHaveBeenCalledWith('p1', 'u1', expect.any(Function));
    await svc.describe('p1', 'u2');
    expect(db.withProjectDb).toHaveBeenCalledTimes(2);
  });
});
