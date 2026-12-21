import { databaseListAnswer, MAX_LISTED_DATABASES, MAX_LISTED_NAME_LENGTH, plausibleDatabaseName, shapeDatabaseList } from './database-list';

describe('the database list a validate without a database answers', () => {
  it('keeps plausible names only, drops excluded ones without case, dedupes and sorts', () => {
    const { databases, moreDatabases } = shapeDatabaseList(
      [
        { name: 'shop', bytes: '1024' },
        { name: 'Admin', bytes: 1 },
        { name: 'crm', bytes: -5 },
        { name: 'shop', bytes: 9 },
        { name: '', bytes: 1 },
        { name: 'bad\u0000name' },
        { name: 'x'.repeat(MAX_LISTED_NAME_LENGTH + 1) },
        { name: 42 },
        { name: 'big', bytes: BigInt(5) * BigInt(1024 ** 3) },
        { name: 'app', bytes: 'not a number', label: 'App database' },
      ],
      { exclude: ['admin'] },
    );
    expect(databases).toEqual([
      { name: 'app', sizeBytes: null, label: 'App database' },
      { name: 'big', sizeBytes: 5 * 1024 ** 3 },
      { name: 'crm', sizeBytes: null },
      { name: 'shop', sizeBytes: 1024 },
    ]);
    expect(moreDatabases).toBe(false);
    expect(plausibleDatabaseName('ok')).toBe(true);
    expect(plausibleDatabaseName('a\nb')).toBe(false);
  });

  it('cuts at the cap and says so, also when the source itself read past its own cap', () => {
    const rows = Array.from({ length: MAX_LISTED_DATABASES + 5 }, (_, i) => ({ name: `db${String(i).padStart(4, '0')}` }));
    const cut = shapeDatabaseList(rows);
    expect(cut.databases).toHaveLength(MAX_LISTED_DATABASES);
    expect(cut.databases[0].name).toBe('db0000');
    expect(cut.moreDatabases).toBe(true);
    expect(shapeDatabaseList(rows.slice(0, 3), { sourceCut: true }).moreDatabases).toBe(true);
  });

  it('answers flagged so the user must choose, with no tables and the cut in the warnings', () => {
    const a = databaseListAnswer({ host: 'db.example.com', user: 'reader', version: 'PostgreSQL 16.4', rows: [{ name: 'shop', bytes: 10 }], sourceCut: true, verified: true });
    expect(a).toEqual({
      valid: true,
      chooseDatabase: true,
      host: 'db.example.com',
      user: 'reader',
      version: 'PostgreSQL 16.4',
      databases: [{ name: 'shop', sizeBytes: 10 }],
      databaseLimit: MAX_LISTED_DATABASES,
      moreDatabases: true,
      warnings: [expect.stringMatching(/more than 200 databases/)],
      tls: { verified: true },
    });
    expect(a).not.toHaveProperty('tables');
  });
});
