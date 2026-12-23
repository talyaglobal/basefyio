import { describe, expect, it } from 'vitest';
import { schemaToSql, schemaToTypes, type DatabaseSchema, type SchemaColumn, type SchemaTable } from './schema.js';

const column = (name: string, wire: string, extra: Partial<SchemaColumn> = {}): SchemaColumn => ({
  name, wire, type: wire, notNull: false, neverNull: false, default: null, identity: '', generated: '', collation: null,
  enumValues: null, local: true, ...extra,
});
const table = (name: string, columns: SchemaColumn[], extra: Partial<SchemaTable> = {}): SchemaTable => ({
  oid: name, name, kind: 'r', columns, partitionKey: null, partitionBound: null, parents: [], constraints: [], rls: false,
  forceRls: false, unlogged: false, options: null, viewDef: null, dependsOn: [], ...extra,
});
const schema = (tables: SchemaTable[], extra: Partial<DatabaseSchema> = {}): DatabaseSchema => ({
  extensions: [], types: [], sequences: [], tables, functions: [], indexes: [], triggers: [], policies: [], skipped: [], ...extra,
});
const required = { notNull: true, neverNull: true };

describe('schemaToTypes', () => {
  it('types values as the API sends them', () => {
    const out = schemaToTypes(
      schema([
        table('t', [
          column('id', 'int8', required), column('price', 'numeric'), column('n', 'int4', required), column('ok', 'bool'),
          column('js', 'jsonb'), column('tags', '_text'), column('sums', '_int8'), column('mood', 'mood', { enumValues: ['a', 'b"c'] }),
          column('moods', '_mood'), column('at', 'timestamptz', { ...required, default: 'now()' }),
        ]),
      ]),
    );
    for (const line of [
      'id: string;', 'price?: string | null;', 'n: number;', 'ok?: boolean | null;', 'js?: Json | null;',
      'tags?: (string | null)[] | null;', 'sums?: (string | null)[] | null;', 'mood?: "a" | "b\\"c" | null;',
      'moods?: string | null;', 'at?: string;',
    ]) {
      expect(out).toContain(`  ${line}\n`);
    }
  });

  it('writes valid names for any table and column', () => {
    const out = schemaToTypes(
      schema([table('order-items', [column('first name', 'text')]), table('order_items', []), table('2fa', []), table('json', [])]),
    );
    expect(out).toContain('  "order-items": OrderItems;\n  order_items: OrderItems2;\n  "2fa": Table2fa;\n  json: Json2;');
    expect(out).toContain('"first name"?: string | null;');
  });
});

describe('schemaToSql', () => {
  it('writes a view after the views it reads and a partition after its table', () => {
    const out = schemaToSql(
      schema([
        table('a_view', [], { kind: 'v', viewDef: 'SELECT 1 FROM public.b_view;', dependsOn: ['b_view'] }),
        table('b_view', [], { kind: 'v', viewDef: 'SELECT 1;' }),
        table('a_part', [], { parents: ['z'], partitionBound: 'DEFAULT' }),
        table('z', [column('x', 'int4')], { kind: 'p', partitionKey: 'LIST (x)' }),
      ]),
    );
    expect(out.indexOf('"b_view"')).toBeLessThan(out.indexOf('"a_view"'));
    expect(out.indexOf('EXISTS public."z"')).toBeLessThan(out.indexOf('"a_part" PARTITION OF public."z" DEFAULT;'));
  });

  it('quotes names and picks a quoting tag the statement does not use', () => {
    const out = schemaToSql(
      schema([table('we"ird', [column('a"b', 'text')])], { policies: [{ name: 'p', table: 't', def: "CREATE POLICY p ON t USING (x = '$bf$')" }] }),
    );
    expect(out).toContain('public."we""ird" (\n  "a""b" text\n)');
    expect(out).toContain('DO $bf1$ BEGIN');
  });
});
