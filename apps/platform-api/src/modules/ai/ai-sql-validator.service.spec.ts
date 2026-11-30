import {
  AiSqlValidatorService,
  containsSchemaChange,
  planValidation,
  runValidation,
} from './ai-sql-validator.service';

/**
 * A fake connection that answers like Postgres for the shapes the validator
 * sends: EXPLAIN of a known table plans, EXPLAIN of a missing one fails, a
 * schema change in a READ ONLY transaction is refused with 25006, and a syntax
 * error is reported with its position.
 */
function fakeClient(opts: { knownTables?: string[] } = {}) {
  const known = opts.knownTables ?? ['notes'];
  const sent: { text: string; extended: boolean }[] = [];
  const pgError = (message: string, code: string, position?: number) =>
    Object.assign(new Error(message), { code, ...(position ? { position: String(position) } : {}) });
  const client: any = {
    query: jest.fn(async (q: any) => {
      const text: string = typeof q === 'string' ? q : q.text;
      sent.push({ text, extended: typeof q === 'object' && q.queryMode === 'extended' });
      if (/^(BEGIN READ ONLY|SET LOCAL|SAVEPOINT|ROLLBACK)/.test(text)) return { rows: [] };
      const syntaxAt = text.search(/ON UPDATE CURRENT_TIMESTAMP|FOR INSERT, UPDATE|SELEC /);
      if (syntaxAt >= 0) throw pgError('syntax error at or near "UPDATE"', '42601', syntaxAt + 1);
      if (/^EXPLAIN /.test(text)) {
        const m = /\b(?:FROM|INTO|UPDATE)\s+([a-z_]+)/i.exec(text);
        if (m && !known.includes(m[1])) throw pgError(`relation "${m[1]}" does not exist`, '42P01');
        return { rows: [{ 'QUERY PLAN': 'Seq Scan' }] };
      }
      if (/^(CREATE|ALTER|DROP|GRANT)/.test(text)) {
        throw pgError(`cannot execute ${text.split(' ')[0]} in a read-only transaction`, '25006');
      }
      throw new Error(`unexpected statement sent: ${text}`);
    }),
  };
  return { client, sent };
}

describe('planValidation', () => {
  it('plans reads and data changes, syntax-checks schema changes and skips the rest', () => {
    const plan = planValidation(
      `SELECT 1; INSERT INTO notes(title) VALUES ('a;b'); CREATE TABLE t (id int); DO $$ BEGIN PERFORM 1; END $$; COMMIT; EXPLAIN ANALYZE DELETE FROM notes; EXPLAIN SELECT 1`,
    );
    expect(plan.map((p) => `${p.command}:${p.method}`)).toEqual([
      'SELECT:explain',
      'INSERT:explain',
      'CREATE:syntax',
      'DO:skip',
      'COMMIT:skip',
      'EXPLAIN:skip',
      'EXPLAIN:as-is',
    ]);
  });

  it('refuses a statement that cannot start a PostgreSQL command without sending it', () => {
    const [p] = planValidation('SELEC 1');
    expect(p.method).toBe('reject');
    expect(p.reason).toBe('syntax error at or near "SELEC"');
  });

  it('knows when earlier blocks change the schema', () => {
    expect(containsSchemaChange('CREATE TABLE notes (id int);')).toBe(true);
    expect(containsSchemaChange('SELECT 1')).toBe(false);
    expect(containsSchemaChange(undefined)).toBe(false);
  });
});

describe('runValidation', () => {
  it('accepts a valid read and plans it with EXPLAIN only', async () => {
    const { client, sent } = fakeClient();
    const sql = 'SELECT * FROM notes WHERE id = 1';
    const r = await runValidation(client, sql, planValidation(sql));
    expect(r).toEqual([expect.objectContaining({ status: 'valid', method: 'explain' })]);
    expect(sent.find((s) => s.text.includes('notes'))).toEqual({ text: `EXPLAIN ${sql}`, extended: true });
  });

  it('reports a syntax error with its line in the submitted SQL', async () => {
    const { client } = fakeClient();
    const sql = 'CREATE TABLE notes (\n  id int,\n  updated_at timestamp ON UPDATE CURRENT_TIMESTAMP\n)';
    const r = await runValidation(client, sql, planValidation(sql));
    expect(r[0]).toEqual(expect.objectContaining({ status: 'invalid', method: 'syntax', code: '42601', line: 3 }));
    expect(r[0].message).toMatch(/syntax error/);
  });

  it('treats the read-only refusal of a DDL statement as valid syntax', async () => {
    const { client } = fakeClient();
    const sql = `ALTER TABLE notes ENABLE ROW LEVEL SECURITY;\nCREATE POLICY "own" ON notes FOR ALL TO authenticated USING (auth.uid() = user_id::text)`;
    const r = await runValidation(client, sql, planValidation(sql));
    expect(r.map((s) => [s.status, s.method])).toEqual([
      ['valid', 'syntax'],
      ['valid', 'syntax'],
    ]);
  });

  it('reports a missing table, unless an earlier statement creates it', async () => {
    const { client } = fakeClient();
    const missing = 'SELECT * FROM posts';
    expect((await runValidation(client, missing, planValidation(missing)))[0]).toEqual(
      expect.objectContaining({ status: 'invalid', code: '42P01' }),
    );
    const script = 'CREATE TABLE posts (id int); INSERT INTO posts VALUES (1)';
    const r = await runValidation(client, script, planValidation(script));
    expect(r.map((s) => s.status)).toEqual(['valid', 'unchecked']);
    const later = await runValidation(client, missing, planValidation(missing), { afterSchemaChange: true });
    expect(later[0].status).toBe('unchecked');
  });

  it('never persists: read-only transaction, extended protocol, always rolled back, no COMMIT', async () => {
    const { client, sent } = fakeClient();
    const sql = `DROP TABLE notes; DELETE FROM notes; COMMIT; DO $$ BEGIN DELETE FROM notes; END $$; SELEC 1`;
    await runValidation(client, sql, planValidation(sql));
    expect(sent[0].text).toBe('BEGIN READ ONLY');
    expect(sent[sent.length - 1].text).toBe('ROLLBACK');
    expect(sent.some((s) => /^COMMIT|^END\b|^DO\b/i.test(s.text))).toBe(false);
    // Every statement that carries the caller's SQL goes alone over the extended protocol.
    const checks = sent.filter((s) => !/^(BEGIN READ ONLY|SET LOCAL|SAVEPOINT|ROLLBACK)/.test(s.text));
    // DROP (syntax) and DELETE (EXPLAIN); COMMIT and DO are not sent, SELEC is refused locally.
    expect(checks.length).toBe(2);
    expect(checks.every((s) => s.extended)).toBe(true);
    // The DELETE was only planned.
    expect(checks.map((s) => s.text)).toContain('EXPLAIN DELETE FROM notes');
  });

  it('rolls back even when the connection fails mid-check', async () => {
    const sent: string[] = [];
    const client: any = {
      query: jest.fn(async (q: any) => {
        const text = typeof q === 'string' ? q : q.text;
        sent.push(text);
        if (text.startsWith('ROLLBACK TO')) throw new Error('connection terminated');
        if (text.startsWith('EXPLAIN')) throw new Error('connection terminated');
        return { rows: [] };
      }),
    };
    await expect(runValidation(client, 'SELECT 1', planValidation('SELECT 1'))).rejects.toThrow();
    expect(sent[sent.length - 1]).toBe('ROLLBACK');
  });
});

describe('AiSqlValidatorService', () => {
  function make(client: any) {
    const db: any = {
      withProjectDb: jest.fn(async (_p: string, _u: string, fn: (c: any) => Promise<unknown>) => fn(client)),
    };
    return { svc: new AiSqlValidatorService(db), db };
  }

  it('refuses what the SQL guard refuses without touching the database', async () => {
    const { client } = fakeClient();
    const { svc, db } = make(client);
    const r = await svc.validate('p1', 'u1', `COPY notes TO PROGRAM 'curl evil'`);
    expect(r.status).toBe('invalid');
    expect(r.message).toMatch(/Forbidden SQL operation/);
    expect(db.withProjectDb).not.toHaveBeenCalled();
  });

  it('summarises valid, invalid and partly checked SQL', async () => {
    const { client } = fakeClient();
    const { svc } = make(client);
    expect((await svc.validate('p1', 'u1', 'SELECT * FROM notes')).status).toBe('valid');
    const bad = await svc.validate('p1', 'u1', 'SELEC 1');
    expect(bad.status).toBe('invalid');
    expect(bad.message).toMatch(/syntax error/);
    const ddl = await svc.validate('p1', 'u1', 'CREATE TABLE x (id int)');
    expect(ddl).toEqual(expect.objectContaining({ status: 'valid' }));
    expect(ddl.message).toMatch(/Syntax is valid/);
    expect((await svc.validate('p1', 'u1', 'VACUUM notes')).status).toBe('unchecked');
  });

  it('uses earlier blocks only to excuse a missing object, never runs them', async () => {
    const { client, sent } = fakeClient();
    const { svc } = make(client);
    const r = await svc.validate('p1', 'u1', 'INSERT INTO posts VALUES (1)', 'CREATE TABLE posts (id int);');
    expect(r.status).toBe('unchecked');
    expect(sent.some((s) => s.text.startsWith('CREATE TABLE posts'))).toBe(false);
  });

  it('says it could not check when the project database is unreachable', async () => {
    const db: any = { withProjectDb: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
    const svc = new AiSqlValidatorService(db);
    const r = await svc.validate('p1', 'u1', 'SELECT 1');
    expect(r.status).toBe('unchecked');
    expect(r.message).toMatch(/Could not reach/);
  });
});
