import { createServer, type Server } from 'net';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { projectDbPassword } from './project-password';

const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const int32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};

describe('projectDbPassword', () => {
  let server: Server;
  let accepted = 'old';
  const seen: string[] = [];

  /** Just enough of PostgreSQL to ask for a password, check it and answer one empty query. */
  beforeAll(async () => {
    server = createServer((socket) => {
      let started = false;
      socket.on('error', () => undefined);
      socket.on('data', (data) => {
        if (!started) {
          started = true;
          socket.write(message('R', int32(3)));
          return;
        }
        const type = String.fromCharCode(data[0]);
        if (type === 'p') {
          const password = data.subarray(5, data.length - 1).toString();
          seen.push(password);
          if (password !== accepted) {
            socket.end(message('E', Buffer.from('SFATAL\0C28P01\0Mpassword authentication failed\0\0')));
            return;
          }
          socket.write(Buffer.concat([message('R', int32(0)), message('Z', Buffer.from('I'))]));
        } else if (type === 'Q') {
          socket.write(Buffer.concat([message('I', Buffer.alloc(0)), message('Z', Buffer.from('I'))]));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));
  afterEach(() => jest.restoreAllMocks());

  it('a kept pool connects with the new password after a rotation', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let stored = 'old';
    const findFirst = jest.fn(async () => ({ dbPassword: stored }));
    const pool = new Pool({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      user: 'u',
      database: 'd',
      password: projectDbPassword({ project: { findFirst } }, 'p1', 'old'),
      max: 2,
    });
    try {
      const first = await pool.connect();
      expect(findFirst).not.toHaveBeenCalled();
      stored = accepted = 'new';
      now += 60_000;
      const second = await pool.connect();
      expect(seen).toEqual(['old', 'new']);
      first.release(true);
      second.release(true);
    } finally {
      await pool.end();
    }
  });

  it('keeps the last known password when the platform database does not answer', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const read = projectDbPassword({ project: { findFirst: async () => Promise.reject(new Error('down')) } }, 'p1', 'old');
    now += 60_000;
    await expect(read()).resolves.toBe('old');
  });

  it.each([
    'modules/projects/public-api.service.ts',
    'modules/projects/public-collection-api.service.ts',
    'modules/project-db/project-rls-runner.ts',
    'modules/realtime-data/realtime-policy.service.ts',
  ])('%s asks for the password with each connection of its kept pools', (file) => {
    const src = readFileSync(join(__dirname, '../..', file), 'utf8');
    expect(src).toContain('password: projectDbPassword(this.prisma, projectId, project.dbPassword)');
    expect(src).not.toContain('password: project.dbPassword,');
  });
});
