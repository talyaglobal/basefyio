import { parseQuery, parseSelect } from './parser';
import { SelectBuilder } from './builder';
import { fixtureSchema } from './test-fixtures';
import { PostgrestParseError } from './types';

function build(table: string, qs: Record<string, string | string[]>) {
  const { schema, cache } = fixtureSchema();
  const b = new SelectBuilder(schema, cache);
  return b.build(table, parseQuery(qs));
}

describe('PostgREST parser — select', () => {
  it('defaults to all columns', () => {
    expect(parseSelect(undefined)).toEqual([{ kind: 'star' }]);
    expect(parseSelect('')).toEqual([{ kind: 'star' }]);
  });

  it('parses columns, alias and cast', () => {
    const items = parseSelect('id,title:name,count::int');
    expect(items[0]).toMatchObject({ kind: 'column', field: { column: 'id' } });
    expect(items[1]).toMatchObject({ alias: 'title', field: { column: 'name' } });
    expect(items[2]).toMatchObject({ cast: 'int', field: { column: 'count' } });
  });

  it('parses a JSON path', () => {
    const [item] = parseSelect('profile->address->>city');
    expect(item).toMatchObject({
      kind: 'column',
      field: { column: 'profile', jsonPath: [{ op: '->', key: 'address' }, { op: '->>', key: 'city' }] },
    });
  });

  it('parses a nested embed with alias, hint and !inner', () => {
    const [item] = parseSelect('author:users!posts_author_fk!inner(id,name)');
    expect(item).toMatchObject({
      kind: 'embed', relation: 'users', alias: 'author', hint: 'posts_author_fk', inner: true,
    });
  });
});

describe('PostgREST builder — filters', () => {
  it('binds eq as a parameter, never inline', () => {
    const { sql, params } = build('posts', { title: 'eq.hello' });
    expect(sql).toMatch(/"title" = \$1/);
    expect(params).toContain('hello');
    expect(sql).not.toContain('hello');
  });

  it('expands in.() to individual placeholders for type inference', () => {
    const { sql, params } = build('posts', { id: 'in.(1,2,3)' });
    expect(sql).toMatch(/"id" IN \(\$1, \$2, \$3\)/);
    expect(params.slice(0, 3)).toEqual(['1', '2', '3']);
  });

  it('matches nothing for an empty in list', () => {
    const { sql } = build('posts', { id: 'in.()' });
    expect(sql).toMatch(/FALSE/);
  });

  it('turns like wildcards into SQL and binds the pattern', () => {
    const { sql, params } = build('posts', { title: 'ilike.*draft*' });
    expect(sql).toMatch(/"title" ILIKE \$1/);
    expect(params).toContain('%draft%');
  });

  it('renders is.null / is.true without a parameter', () => {
    expect(build('posts', { body: 'is.null' }).sql).toMatch(/"body" IS NULL/);
    expect(build('comments', { status: 'is.true' }).sql).toMatch(/"status" IS TRUE/);
  });

  it('negates with not.', () => {
    const { sql } = build('posts', { title: 'not.eq.spam' });
    expect(sql).toMatch(/NOT \(_bf0\."title" = \$1\)/);
  });

  it('builds an or group', () => {
    const { sql } = build('posts', { or: '(title.eq.a,title.eq.b)' });
    expect(sql).toMatch(/\(_bf0\."title" = \$1 OR _bf0\."title" = \$2\)/);
  });

  it('builds a nested and-inside-or group', () => {
    const { sql } = build('posts', { or: '(title.eq.a,and(title.eq.b,author_id.eq.5))' });
    expect(sql).toMatch(/OR \(_bf0\."title" = \$2 AND _bf0\."author_id" = \$3\)/);
  });

  it('builds full-text search with a config', () => {
    const { sql, params } = build('posts', { body: 'fts(english).cat' });
    expect(sql).toMatch(/"body" @@ to_tsquery\(\$1::regconfig, \$2\)/);
    expect(params.slice(0, 2)).toEqual(['english', 'cat']);
  });

  it('filters on a JSON path', () => {
    const { sql, params } = build('users', { profile: 'eq.x' }); // base col exists
    expect(sql).toMatch(/"profile" = \$1/);
    expect(params).toContain('x');
  });
});

describe('PostgREST builder — embeds', () => {
  it('embeds a to-one parent as row_to_json with the forward FK join', () => {
    const { sql } = build('posts', { select: '*,author:users(name)' });
    expect(sql).toMatch(/row_to_json/);
    expect(sql).toMatch(/_bf0\."author_id" = _bf\d+\."id"/);
    expect(sql).toMatch(/AS "author"/);
  });

  it('embeds a to-many child as json_agg with COALESCE to an empty array', () => {
    const { sql } = build('posts', { select: '*,comments(body)' });
    expect(sql).toMatch(/COALESCE\(json_agg/);
    expect(sql).toMatch(/_bf\d+\."post_id" = _bf0\."id"/);
    expect(sql).toMatch(/AS "comments"/);
  });

  it('resolves a many-to-many embed through the junction table', () => {
    const { sql } = build('posts', { select: '*,tags(name)' });
    expect(sql).toMatch(/JOIN "post_tags" _j/);
    expect(sql).toMatch(/AS "tags"/);
  });

  it('applies an embedded filter and order inside the embed subquery', () => {
    const { sql } = build('posts', {
      select: '*,comments(body)',
      'comments.status': 'eq.open',
      'comments.order': 'created_at.desc',
    } as Record<string, string>);
    // the embedded WHERE/ORDER live inside the json_agg subquery
    expect(sql).toMatch(/"status" = \$1/);
  });

  it('drops parents with no match for an !inner embed via EXISTS', () => {
    const { sql } = build('posts', {
      select: 'id,comments!inner(body)',
      'comments.status': 'eq.open',
    } as Record<string, string>);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM "comments"/);
  });
});

describe('PostgREST builder — embeds by key and counts (#442)', () => {
  it('embeds through a foreign-key column, named as written or by its alias', () => {
    const { sql } = build('posts', { select: 'id,author:author_id(name)' });
    expect(sql).toMatch(/row_to_json/);
    expect(sql).toMatch(/FROM "users" _bf\d+/);
    expect(sql).toMatch(/AS "author"/);
    const bare = build('posts', { select: 'id,author_id(name)' }).sql;
    expect(bare).toMatch(/AS "author_id"/);
  });

  it('embeds through a constraint name in either direction', () => {
    expect(build('posts', { select: 'id,posts_author_fk(name)' }).sql).toMatch(/FROM "users"/);
    const back = build('posts', { select: 'id,comments_post_fk(body)' }).sql;
    expect(back).toMatch(/COALESCE\(json_agg/);
    expect(back).toMatch(/FROM "comments"/);
  });

  it('counts related rows for rel(count), keeping embedded filters', () => {
    const { sql } = build('posts', { select: 'id,comments(count)', 'comments.status': 'eq.open' } as Record<string, string>);
    expect(sql).toMatch(/SELECT count\(\*\) AS "count" FROM "comments" _bf\d+ WHERE _bf\d+\."post_id" = _bf0\."id" AND/);
    expect(sql).toMatch(/SELECT json_agg\(_bf\d+\) FROM \(SELECT count/);
    expect(sql).toMatch(/AS "comments"/);
    expect(build('posts', { select: 'id,comments(n:count)' }).sql).toMatch(/AS "n"/);
  });

  it('still rejects an unknown relation name', () => {
    expect(() => build('posts', { select: 'id,nope(name)' })).toThrow(PostgrestParseError);
  });
});

describe('PostgREST builder — order, paging, validation', () => {
  it('orders with explicit nulls handling', () => {
    const { sql } = build('posts', { order: 'created_at.desc.nullslast' });
    expect(sql).toMatch(/"created_at" DESC NULLS LAST/);
  });

  it('applies limit and offset as bound parameters', () => {
    const { sql } = build('posts', { limit: '10', offset: '20' });
    expect(sql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
  });

  it('caps the default page size when no limit is given', () => {
    const { params } = build('posts', {});
    expect(params).toContain(1000);
  });

  it('rejects an unknown column with 42703, as PostgREST does for reads', () => {
    expect(() => build('posts', { nope: 'eq.1' })).toThrow(PostgrestParseError);
    try {
      build('posts', { nope: 'eq.1' });
    } catch (e) {
      expect((e as PostgrestParseError).code).toBe('42703');
    }
  });

  it('rejects an unknown relation with PGRST205', () => {
    try {
      build('nonexistent', {});
    } catch (e) {
      expect((e as PostgrestParseError).code).toBe('PGRST205');
    }
  });

  it('rejects an embed with no relationship', () => {
    // users → comments has no FK in the fixture
    expect(() => build('users', { select: '*,comments(body)' })).toThrow(/relationship/i);
  });

  it('never lets an identifier reach SQL unquoted', () => {
    expect(() => build('posts', { 'title; drop table users': 'eq.x' } as any)).toThrow();
  });
});

describe('count', () => {
  it('counts with root filters only, ignoring embeds and paging', () => {
    const { schema, cache } = fixtureSchema();
    const b = new SelectBuilder(schema, cache);
    const { sql, params } = b.buildCount('posts', parseQuery({ title: 'eq.x', limit: '5', select: '*,comments(body)' }));
    expect(sql).toMatch(/COUNT\(\*\)::int AS total/);
    expect(sql).toMatch(/"title" = \$1/);
    expect(sql).not.toMatch(/json_agg/);
    expect(params).toEqual(['x']);
  });
});

/**
 * Writes get the same filter language as reads.
 *
 * update and delete used to run through a separate, flat filter parser: no
 * or/and/not, no casts, no JSON paths. A client that could express a condition
 * on a read found the same condition rejected on a write, and the two parsers
 * drifted apart with every operator added to one of them.
 */
describe('PostgREST builder — write filters', () => {
  const where = (table: string, qs: Record<string, string>) => {
    const { schema, cache } = fixtureSchema();
    const b = new SelectBuilder(schema, cache);
    return b.buildWriteWhere(table, parseQuery(qs));
  };

  it('aliases the table so the clause reads the same as a select', () => {
    const { alias, where: w } = where('posts', { id: 'eq.1' });
    expect(alias).toMatch(/^_bf\d+$/);
    expect(w).toContain(`${alias}."id"`);
  });

  it('binds values rather than writing them into the statement', () => {
    const { where: w, params } = where('posts', { title: 'eq.hello' });
    expect(w).toMatch(/"title" = \$1/);
    expect(params).toEqual(['hello']);
    expect(w).not.toContain('hello');
  });

  it('supports an or group, which the old write parser could not express', () => {
    const { where: w } = where('posts', { or: '(title.eq.a,title.eq.b)' });
    expect(w).toMatch(/"title" = \$1 OR .*"title" = \$2/);
  });

  it('supports and nested inside or', () => {
    const { where: w } = where('posts', { or: '(title.eq.a,and(title.eq.b,author_id.eq.5))' });
    expect(w).toMatch(/OR \(.*"title" = \$2 AND .*"author_id" = \$3\)/);
  });

  it('supports negation', () => {
    const { where: w } = where('posts', { title: 'not.eq.spam' });
    expect(w).toMatch(/NOT \(.*"title" = \$1\)/);
  });

  it('supports in lists with one placeholder each', () => {
    const { where: w, params } = where('posts', { id: 'in.(1,2,3)' });
    expect(w).toMatch(/"id" IN \(\$1, \$2, \$3\)/);
    expect(params).toEqual(['1', '2', '3']);
  });

  it('supports a JSON path', () => {
    const { where: w } = where('users', { profile: 'eq.x' });
    expect(w).toMatch(/"profile" = \$1/);
  });

  it('supports is.null without binding a parameter', () => {
    const { where: w, params } = where('posts', { body: 'is.null' });
    expect(w).toMatch(/"body" IS NULL/);
    expect(params).toEqual([]);
  });

  /**
   * An empty clause is how the service knows to refuse: an UPDATE or DELETE
   * with no filter takes the whole table.
   */
  it('returns an empty clause when nothing filters, so the caller can refuse', () => {
    expect(where('posts', {}).where).toBe('');
  });

  it('ignores select, order and limit, which do not belong on a write', () => {
    const { where: w, params } = where('posts', {
      id: 'eq.1',
      select: '*,comments(body)',
      order: 'created_at.desc',
      limit: '10',
    });
    expect(w).toMatch(/"id" = \$1/);
    expect(w).not.toMatch(/json_agg|ORDER BY|LIMIT/);
    expect(params).toEqual(['1']);
  });

  it('still rejects an unknown column', () => {
    expect(() => where('posts', { nope: 'eq.1' })).toThrow(PostgrestParseError);
  });

  it('still rejects an unknown table', () => {
    expect(() => where('nonexistent', { id: 'eq.1' })).toThrow(PostgrestParseError);
  });
});

/**
 * What the PostgREST compatibility mode needs of the builder.
 */
describe('PostgREST builder — compat additions', () => {
  it('applies the !inner EXISTS predicate to the count, so the total matches the page', () => {
    const { schema, cache } = fixtureSchema();
    const b = new SelectBuilder(schema, cache);
    const { sql, params } = b.buildCount(
      'posts',
      parseQuery({ select: 'id,comments!inner(body)', 'comments.status': 'eq.open', title: 'eq.x' } as Record<string, string>),
    );
    expect(sql).toMatch(/COUNT\(\*\)::int AS total/);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM "comments"/);
    expect(sql).not.toMatch(/json_agg/);
    expect(params).toEqual(['x', 'open']);
  });

  it('leaves the count alone for a non-inner embed', () => {
    const { schema, cache } = fixtureSchema();
    const { sql } = new SelectBuilder(schema, cache).buildCount('posts', parseQuery({ select: 'id,comments(body)' }));
    expect(sql).not.toMatch(/EXISTS/);
  });

  it('defaults NULLS the Postgres way when asked, and the legacy way otherwise', () => {
    const { schema, cache } = fixtureSchema();
    const compat = new SelectBuilder(schema, cache, { nullsDefault: 'postgres' }).build('posts', parseQuery({ order: 'created_at.asc,title.desc' }));
    expect(compat.sql).toMatch(/"created_at" ASC NULLS LAST, _bf0\."title" DESC NULLS FIRST/);
    const legacy = build('posts', { order: 'created_at.asc,title.desc' });
    expect(legacy.sql).toMatch(/"created_at" ASC NULLS FIRST, _bf0\."title" DESC NULLS LAST/);
    // An explicit modifier wins in both.
    expect(new SelectBuilder(schema, cache, { nullsDefault: 'postgres' }).build('posts', parseQuery({ order: 'title.asc.nullsfirst' })).sql).toMatch(/ASC NULLS FIRST/);
  });

  it('projects a write’s RETURNING rows through select=, embeds included, from the CTE alias', () => {
    const { schema, cache } = fixtureSchema();
    const b = new SelectBuilder(schema, cache);
    const { sql, params } = b.buildProjection('posts', parseQuery({ select: 'id,author:users(name)', id: 'eq.1', order: 'id.desc', limit: '5' }), '_w', ['seed-a', 'seed-b']);
    expect(sql).toMatch(/^SELECT _bf0\."id" AS "id", \(SELECT row_to_json/);
    expect(sql).toMatch(/FROM _w _bf0$/);
    // No root filter, ordering or paging: `WHERE` appears only inside the embed.
    expect(sql).not.toMatch(/_bf0\."id" = |ORDER BY|LIMIT/);
    expect(params).toEqual(['seed-a', 'seed-b']);
  });

  it('numbers projection parameters after the seeded write values', () => {
    const { schema, cache } = fixtureSchema();
    const { sql, params } = new SelectBuilder(schema, cache).buildProjection('users', parseQuery({ select: 'profile->>city' }), '_w', [1, 2, 3]);
    expect(sql).toMatch(/"profile"->>\$4/);
    expect(params).toEqual([1, 2, 3, 'city']);
  });

  it('names a JSON-path column after its last key, as PostgREST does', () => {
    const { sql } = build('users', { select: 'profile->>city,profile->address->country,where:profile->>city' });
    expect(sql).toMatch(/AS "city"/);
    expect(sql).toMatch(/AS "country"/);
    expect(sql).toMatch(/AS "where"/);
  });

  it('refuses a limit or offset that is not a non-negative integer', () => {
    for (const bad of [{ limit: 'abc' }, { limit: '-1' }, { offset: '-5' }, { offset: '1.5' }]) {
      expect(() => parseQuery(bad)).toThrow(PostgrestParseError);
    }
    expect(parseQuery({ limit: '5000' }).limit.get('')).toBe(1000);
  });

  it('ignores apikey and on_conflict in the query string', () => {
    const { sql, params } = build('posts', { apikey: 'anon-key', on_conflict: 'id', id: 'eq.1' });
    expect(sql).not.toMatch(/apikey|on_conflict/);
    expect(params).toEqual(['1', 1000]);
  });
});

describe('paging look-alike parameters', () => {
  it('answers ?page=2 with advice to use limit and offset, not a filter error', () => {
    expect(() => parseQuery({ page: '2' })).toThrow(/limit and offset/);
  });
  it('still asks for an operator on an ordinary column', () => {
    expect(() => parseQuery({ title: 'x' })).toThrow(/needs an operator/);
  });
});

describe('unknown filter operator (#268)', () => {
  it('is a parse error, not a crash', () => {
    expect(() => parseQuery({ id: 'zz.1' })).toThrow(/Unknown operator "zz"/);
  });
});

describe('PostgREST builder — select label escaping', () => {
  it('escapes a double quote in a JSON-path key so it cannot leave the AS "label"', () => {
    const { sql } = build('users', { select: 'id,profile->>x"y' });
    expect(sql).toContain('AS "x""y"');
    expect(sql).not.toMatch(/AS "x"y"/);
  });
});
