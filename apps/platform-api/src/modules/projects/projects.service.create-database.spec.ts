const queries: string[] = [];
let createFails: { code: string } | null = null;

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    connect: async () => ({
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.startsWith('CREATE DATABASE') && createFails) throw createFails;
        return { rows: [] };
      },
      release: () => undefined,
    }),
    end: async () => undefined,
  })),
}));

import { Logger } from '@nestjs/common';
import { ProjectsService } from './projects.service';

/**
 * #339: a project database is closed to PUBLIC even when the create is retried and the database
 * already exists (the first attempt made it, then failed before the REVOKE).
 */
function build() {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = new Logger('test');
  svc.config = { get: () => undefined };
  return svc;
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

beforeEach(() => {
  queries.length = 0;
  createFails = null;
});

describe.each([
  ['createDatabase', (svc: any) => svc.createDatabase('kb_abc')],
  ['createDatabaseOnHost', (svc: any) => svc.createDatabaseOnHost('kb_abc', 'db.example', 5432, 'admin', 'pw')],
])('%s (#339)', (_name, run) => {
  it('revokes CONNECT from PUBLIC right after creating the database', async () => {
    await run(build());
    expect(queries).toEqual(['CREATE DATABASE "kb_abc"', 'REVOKE CONNECT ON DATABASE "kb_abc" FROM PUBLIC']);
  });

  it('still revokes CONNECT from PUBLIC when the database already exists (retried create)', async () => {
    createFails = { code: '42P04' };
    await run(build());
    expect(queries).toEqual(['CREATE DATABASE "kb_abc"', 'REVOKE CONNECT ON DATABASE "kb_abc" FROM PUBLIC']);
  });
});
