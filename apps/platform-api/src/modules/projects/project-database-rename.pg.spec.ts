/**
 * The name a project row gets for its database and login must be the name the server has, on a
 * real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set (a scratch server, never a shared one).
 */
import { randomUUID } from 'crypto';
import { Client, Pool } from 'pg';
import { Logger } from '@nestjs/common';
import { ProjectsService } from './projects.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

jest.setTimeout(60_000);

d('renaming a project database and its login', () => {
  const id = randomUUID().slice(0, 8);
  const [db, trash, user, trashUser] = [`rn_${id}`, `rn_${id}_del1`, `rnu_${id}`, `rnu_${id}_del1`];
  let admin: Client;
  let svc: any;

  const urlOf = (name: string, login?: string) => {
    const u = new URL(url!);
    u.pathname = `/${name}`;
    if (login) [u.username, u.password] = [login, 'pw'];
    return u.toString();
  };
  const exists = async (name: string) =>
    (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1;
  const connects = async (name: string, login: string) => {
    const c = new Client({ connectionString: urlOf(name, login) });
    try {
      await c.connect();
      await c.query('CREATE TABLE IF NOT EXISTS public.probe (a int)');
      return true;
    } catch {
      return false;
    } finally {
      await c.end().catch(() => undefined);
    }
  };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    admin = new Client({ connectionString: url });
    await admin.connect();
    const u = new URL(url!);
    const cfg: Record<string, unknown> = {
      'database.host': u.hostname,
      'database.port': Number(u.port),
      'database.user': u.username,
      'database.password': u.password,
    };
    svc = Object.create(ProjectsService.prototype);
    svc.logger = new Logger('test');
    svc.config = { get: (k: string) => cfg[k] };
    svc.getAdminPool = () => new Pool({ connectionString: url });
  });

  beforeEach(() => admin.query(`CREATE DATABASE "${db}"`));

  afterEach(async () => {
    for (const name of [db, trash]) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    for (const name of [user, trashUser]) await admin.query(`DROP ROLE IF EXISTS "${name}"`);
  });

  afterAll(async () => {
    await admin?.end();
    jest.restoreAllMocks();
  });

  it('returns the new name once the database has it, and the same call again is harmless', async () => {
    expect(await svc.renameDatabase(db, trash)).toBe(trash);
    expect(await exists(trash)).toBe(true);
    // The first attempt went through but its answer was lost: the truth is still the new name.
    expect(await svc.renameDatabase(db, trash)).toBe(trash);
    expect(await svc.renameDatabase(trash, trash)).toBe(trash);
  });

  it('gets past a client that connects again right after being disconnected', async () => {
    const real = svc.getAdminPool;
    let held: Client | undefined;
    let refused = 0;
    svc.getAdminPool = () => ({
      connect: async () => ({
        query: async (sql: string, args?: unknown[]) => {
          if (sql.startsWith('ALTER DATABASE') && refused++ === 0) {
            held = new Client({ connectionString: urlOf(db) });
            held.on('error', () => undefined);
            await held.connect();
          }
          return admin.query(sql, args as any[]);
        },
        release: () => undefined,
      }),
      end: async () => undefined,
    });
    try {
      expect(await svc.renameDatabase(db, trash)).toBe(trash);
      expect(refused).toBe(2);
    } finally {
      svc.getAdminPool = real;
      await held?.end().catch(() => undefined);
    }
  });

  it('returns the old name when the database could not be renamed', async () => {
    await admin.query(`CREATE DATABASE "${trash}"`); // the wanted name is taken
    expect(await svc.renameDatabase(db, trash)).toBe(db);
  });

  it('does the same for the login', async () => {
    await admin.query(`CREATE ROLE "${user}" LOGIN`);
    expect(await svc.renameDatabaseUser(user, trashUser)).toBe(trashUser);
    expect(await svc.renameDatabaseUser(user, trashUser)).toBe(trashUser);
    await admin.query(`CREATE ROLE "${user}" LOGIN`);
    expect(await svc.renameDatabaseUser(trashUser, user)).toBe(trashUser);
  });

  it('a login that is already there gets its rights on a database made again', async () => {
    await admin.query(`CREATE ROLE "${user}" LOGIN PASSWORD 'pw'`);
    await admin.query(`REVOKE CONNECT ON DATABASE "${db}" FROM PUBLIC`);
    expect(await connects(db, user)).toBe(false);
    await svc.createDatabaseUser(user, 'pw', db);
    expect(await connects(db, user)).toBe(true);
    // Its rights live in this database, so it goes before the login does.
    await admin.query(`DROP DATABASE "${db}" WITH (FORCE)`);
  });
});
