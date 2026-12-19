import { discoverPgDumps, pickPgDump, type PgDumpBinary } from './pg-dump-binaries';

const IMAGE: Record<string, number> = {
  // The api image: 16 linked on PATH as the default, 16 and 17 under /usr/libexec.
  pg_dump: 16,
  '/usr/libexec/postgresql16/pg_dump': 16,
  '/usr/libexec/postgresql17/pg_dump': 17,
};
const probe = async (bin: string) => IMAGE[bin] ?? null;
// /usr/libexec/postgresql is the unnumbered link to the default version; it is not a second client.
const list = async () => ['postgresql', 'postgresql16', 'postgresql17', 'apk', 'git-core'];

describe('discoverPgDumps', () => {
  it('finds each client of the image once per major version, oldest first; PATH wins for its own major', async () => {
    expect(await discoverPgDumps({ env: {}, probe, list })).toEqual([
      { major: 16, bin: 'pg_dump' },
      { major: 17, bin: '/usr/libexec/postgresql17/pg_dump' },
    ]);
  });

  it('takes MIGRATION_PG_DUMP_BINS instead of looking, and drops a path that does not answer', async () => {
    const found = await discoverPgDumps({
      env: { MIGRATION_PG_DUMP_BINS: ' /opt/pg17/pg_dump, /missing/pg_dump ,/opt/pg14/pg_dump' },
      probe: async (bin) => ({ '/opt/pg17/pg_dump': 17, '/opt/pg14/pg_dump': 14 } as Record<string, number>)[bin] ?? null,
      list: async () => {
        throw new Error('not consulted');
      },
    });
    expect(found).toEqual([
      { major: 14, bin: '/opt/pg14/pg_dump' },
      { major: 17, bin: '/opt/pg17/pg_dump' },
    ]);
  });

  it('a machine without /usr/libexec (or without any client) is not an error', async () => {
    const noDir = async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    };
    expect(await discoverPgDumps({ env: {}, probe, list: noDir })).toEqual([{ major: 16, bin: 'pg_dump' }]);
    expect(await discoverPgDumps({ env: {}, probe: async () => null, list: noDir })).toEqual([]);
    expect(await discoverPgDumps({ env: {}, probe: async () => { throw new Error('spawn failed'); }, list: noDir })).toEqual([]);
  });
});

describe('pickPgDump', () => {
  const installed: PgDumpBinary[] = [
    { major: 16, bin: 'pg_dump' },
    { major: 17, bin: '/usr/libexec/postgresql17/pg_dump' },
  ];

  it('reads a source with the oldest client at least as new as it', () => {
    expect(pickPgDump(installed, 12)?.bin).toBe('pg_dump');
    expect(pickPgDump(installed, 15)?.bin).toBe('pg_dump');
    expect(pickPgDump(installed, 16)?.bin).toBe('pg_dump');
    expect(pickPgDump(installed, 17)?.bin).toBe('/usr/libexec/postgresql17/pg_dump');
  });

  it('has no client for a source newer than every one installed', () => {
    expect(pickPgDump(installed, 18)).toBeNull();
    expect(pickPgDump([], 16)).toBeNull();
  });
});
