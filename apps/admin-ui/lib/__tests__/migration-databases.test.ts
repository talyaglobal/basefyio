import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  appwriteChoice,
  awaitingDatabase,
  changeDatabase,
  chooseDatabaseBlocker,
  choiceFor,
  databaseListLines,
  isDatabaseList,
  listChoice,
  pickDatabase,
} from '../migration-databases';
import english from '../../messages/en/migration.json';
import { connectionDisplay, connectionInput, connectionProblem, EMPTY_POSTGRES_FORM, postgresDatabaseOf, type PostgresForm } from '../postgres-migration';
import { EMPTY_MYSQL_FORM, mysqlConnectionDisplay, mysqlConnectionInput, mysqlDatabaseOf } from '../mysql-migration';
import { EMPTY_MSSQL_FORM, mssqlConnectionInput, mssqlDatabaseOf } from '../mssql-migration';
import type { DatabaseListResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });
const tBlockers = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.blockers' });

const list = (over: Partial<DatabaseListResult> = {}): DatabaseListResult => ({
  valid: true,
  chooseDatabase: true,
  host: 'db.example.com',
  user: 'reader',
  version: 'PostgreSQL 16.4',
  databases: [
    { name: 'crm', sizeBytes: 2 * 1024 * 1024 },
    { name: 'shop', sizeBytes: null },
  ],
  databaseLimit: 200,
  moreDatabases: false,
  warnings: [],
  tls: { verified: true },
  ...over,
});

describe('a list answer', () => {
  it('is told apart from a tested database', () => {
    expect(isDatabaseList(list())).toBe(true);
    expect(isDatabaseList({ valid: true, host: 'h', database: 'shop', tables: [] })).toBe(false);
    expect(isDatabaseList({ chooseDatabase: true })).toBe(false);
    expect(isDatabaseList(null)).toBe(false);
  });

  it('keeps only well-formed entries, at most the cap, without duplicates', () => {
    const raw = list({
      databases: [
        { name: 'a', sizeBytes: 10 },
        { name: 'a', sizeBytes: 11 },
        { name: '', sizeBytes: 1 },
        { name: 'x'.repeat(300), sizeBytes: 1 },
        { name: 'b', sizeBytes: -5 },
        { name: 'c', sizeBytes: Number.NaN, label: 'c' },
        { name: 'd', sizeBytes: 4, label: 'Orders' },
        { name: 7 as unknown as string, sizeBytes: 1 },
      ],
      databaseLimit: 3,
    });
    const choice = listChoice('postgres', raw);
    expect(choice.databases).toEqual([
      { name: 'a', sizeBytes: 10 },
      { name: 'b', sizeBytes: null },
      { name: 'c', sizeBytes: null },
    ]);
    expect(choice.picked).toBeNull();
    expect(choice.pickedMany).toEqual([]);
    expect(choice.allowAll).toBe(false);
    expect(listChoice('postgres', list({ databases: [{ name: 'd', sizeBytes: 4, label: 'Orders' }] })).databases[0].label).toBe('Orders');
  });

  it('writes the console lines: who, what, how many, and the server warnings', () => {
    const text = databaseListLines(list({ moreDatabases: true, warnings: ['More than 200.'] }), { product: 'PostgreSQL', source: 'postgres' }, t)
      .map((l) => `${l.level}:${l.text}`)
      .join('\n');
    expect(text).toContain('success:Connected to reader@db.example.com: PostgreSQL 16.4');
    expect(text).toContain('2+ databases on the server; pick one to migrate, or several (one new project each)');
    // MongoDB and Couchbase can run several too (each with its proposed layout).
    expect(databaseListLines(list(), { product: 'MongoDB', source: 'mongodb' }, t).map((l) => l.text).join('\n')).toContain(
      '2 databases on the server; pick one to migrate, or several (one new project each)',
    );
    expect(databaseListLines(list(), { product: 'Couchbase', source: 'couchbase' }, t).map((l) => l.text).join('\n')).toContain(
      '2 buckets on the server; pick one to migrate, or several (one new project each)',
    );
    expect(text).toContain('warn:More than 200.');
    const empty = databaseListLines(list({ databases: [], user: undefined, version: undefined, tls: { verified: false } }), {
      product: 'Couchbase',
      source: 'couchbase',
    }, t).map((l) => l.text);
    expect(empty[0]).toBe('Connected to db.example.com (Couchbase)');
    expect(empty.join('\n')).toMatch(/not verified/);
    expect(empty.join('\n')).toContain('This login can see no buckets on the server.');
  });
});

describe('the choice', () => {
  it('waits for a pick, takes one from the list, and goes back with "Change database"', () => {
    const c = listChoice('mysql', list());
    expect(awaitingDatabase(c, 'mysql')).toBe(true);
    expect(awaitingDatabase(c, 'postgres')).toBe(false);
    expect(chooseDatabaseBlocker('mysql', tBlockers)).toBe('Choose a database to migrate.');
    expect(chooseDatabaseBlocker('couchbase', tBlockers)).toBe('Choose a bucket to migrate.');
    // Not in the list: nothing changes.
    expect(pickDatabase(c, 'other')).toBe(c);
    expect(pickDatabase(c, null)).toBe(c);
    const picked = pickDatabase(c, 'shop');
    expect(picked.picked).toBe('shop');
    expect(awaitingDatabase(picked, 'mysql')).toBe(false);
    const back = changeDatabase(picked);
    expect(back.picked).toBeNull();
    expect(back.databases).toEqual(c.databases);
  });

  it('belongs to one source', () => {
    const c = listChoice('mssql', list());
    expect(choiceFor(c, 'mssql')).toBe(c);
    expect(choiceFor(c, 'mysql')).toBeNull();
    expect(choiceFor(null, 'mssql')).toBeNull();
  });

  it('Appwrite: all databases by default, or one of two or more', () => {
    expect(appwriteChoice({ host: 'cloud.appwrite.io', databases: [{ name: 'main', sizeBytes: null }] })).toBeNull();
    expect(appwriteChoice({ host: 'cloud.appwrite.io' })).toBeNull();
    const c = appwriteChoice({
      host: 'cloud.appwrite.io',
      databases: [
        { name: 'main', sizeBytes: null, label: 'Main' },
        { name: 'logs', sizeBytes: null },
      ],
    })!;
    expect(c.allowAll).toBe(true);
    expect(c.picked).toBeNull();
    expect(awaitingDatabase(c, 'appwrite')).toBe(false);
    expect(pickDatabase(c, 'logs').picked).toBe('logs');
    expect(pickDatabase(pickDatabase(c, 'logs'), null).picked).toBeNull();
  });

  it('has the field hints', () => {
    // PostgreSQL, MySQL and SQL Server: one database, or several into one new project each.
    expect(english.connection.databaseHint).toBe(
      'Leave empty to list the databases on the server. Pick one database, or several: each becomes its own new project.',
    );
    expect(migrationScreen.mongodb.databaseHint).toMatch(/pick one, or several \(each becomes its own new project\)/);
  });
});

describe('the picked database travels with the request', () => {
  const pg = (over: Partial<PostgresForm>): PostgresForm => ({ ...EMPTY_POSTGRES_FORM, ...over });

  it('PostgreSQL: an empty database is allowed, and a pick goes next to a string that names none', () => {
    expect(connectionProblem(pg({ mode: 'fields', host: 'h.example.com', user: 'u', database: '' }), tProblems)).toBe('');
    expect(connectionProblem(pg({ mode: 'fields', host: 'h.example.com', user: '', database: 'shop' }), tProblems)).toBe('Enter the source connection.');
    const bare = pg({ connectionString: 'postgresql://u:p@db.example.com:5432/' });
    expect(postgresDatabaseOf(bare)).toBe('');
    expect(connectionInput(bare)).toEqual({ connectionString: 'postgresql://u:p@db.example.com:5432/' });
    const picked = { ...bare, database: 'shop' };
    expect(postgresDatabaseOf(picked)).toBe('shop');
    expect(connectionInput(picked)).toEqual({ connectionString: 'postgresql://u:p@db.example.com:5432/', database: 'shop' });
    expect(connectionDisplay(picked)).toBe('u@db.example.com:5432/shop');
    // A string that names its database: as today, nothing next to it.
    const named = pg({ connectionString: 'postgresql://u:p@db.example.com/crm', database: 'shop' });
    expect(postgresDatabaseOf(named)).toBe('crm');
    expect(connectionInput(named)).toEqual({ connectionString: 'postgresql://u:p@db.example.com/crm' });
    // Fields: the database field, empty or picked.
    expect(connectionInput(pg({ mode: 'fields', host: 'h', user: 'u', database: '' }))).toMatchObject({ database: '' });
    expect(connectionInput(pg({ mode: 'fields', host: 'h', user: 'u', database: 'shop' }))).toMatchObject({ database: 'shop' });
  });

  it('MySQL: the same rules', () => {
    const bare = { ...EMPTY_MYSQL_FORM, connectionString: 'mysql://u:p@db.example.com/' };
    expect(mysqlDatabaseOf(bare)).toBe('');
    expect(mysqlConnectionInput(bare)).toEqual({ connectionString: 'mysql://u:p@db.example.com/' });
    expect(mysqlConnectionInput({ ...bare, database: 'shop' })).toEqual({ connectionString: 'mysql://u:p@db.example.com/', database: 'shop' });
    expect(mysqlConnectionDisplay({ ...bare, database: 'shop' })).toBe('u@db.example.com:3306/shop');
    const named = { ...EMPTY_MYSQL_FORM, connectionString: 'mysql://u:p@db.example.com/crm', database: 'shop' };
    expect(mysqlConnectionInput(named)).toEqual({ connectionString: 'mysql://u:p@db.example.com/crm' });
  });

  it('SQL Server: every string form', () => {
    const ado = { ...EMPTY_MSSQL_FORM, connectionString: 'Server=sql.example.com;User ID=u;Password=p' };
    expect(mssqlDatabaseOf(ado)).toBe('');
    expect(mssqlConnectionInput({ ...ado, database: 'shop' })).toEqual({ connectionString: ado.connectionString, database: 'shop' });
    const named = { ...EMPTY_MSSQL_FORM, connectionString: 'Server=sql.example.com;Database=crm;User ID=u;Password=p', database: 'shop' };
    expect(mssqlDatabaseOf(named)).toBe('crm');
    expect(mssqlConnectionInput(named)).toEqual({ connectionString: named.connectionString });
    const jdbc = { ...EMPTY_MSSQL_FORM, connectionString: 'jdbc:sqlserver://sql.example.com:1433;user=u;password=p', database: 'shop' };
    expect(mssqlConnectionInput(jdbc)).toEqual({ connectionString: jdbc.connectionString, database: 'shop' });
  });
});
