/**
 * Test-only MySQL server and dialer. Named *-spec.ts so the build leaves it out and jest does not run it.
 *
 * The server speaks the real wire protocol (mysql2's server side for the greeting, sign-in and packet framing) and
 * answers each query through a handler: OK, an error, a result set with raw column bytes, raw bytes on the wire,
 * or nothing at all. It never offers TLS, so a session that requires TLS refuses it; the plain dialer below is for
 * the specs that read rows through it.
 */
import { AddressInfo } from 'net';
import { dirname, join } from 'path';
import { SafeDialer, type MysqlSslOptions, type SourceTls } from '../../net/safe-dial';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const mysql = require('mysql2');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MYSQL2_DIR = dirname(require.resolve('mysql2'));
// The package exports only its entry points; the server side's packet and flag modules are read by path.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Packet = require(join(MYSQL2_DIR, 'lib/packets/packet.js'));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Client = require(join(MYSQL2_DIR, 'lib/constants/client.js'));

export interface FakeColumn {
  name: string;
  /** MySQL type code (253 VAR_STRING by default). */
  type?: number;
  /** 63 (binary) for raw bytes, 255 (utf8mb4) for text (default). */
  charset?: number;
}

export type FakeAnswer =
  | { ok: true }
  | { error: { code: number; message: string } }
  | { columns: FakeColumn[]; rows: Array<Array<Buffer | string | number | null>> }
  /** Bytes written to the socket as they are (a hostile server). */
  | { raw: Buffer }
  /** A LOCAL INFILE request for this path. */
  | { infile: string }
  /** No answer at all. */
  | { hang: true };

export interface FakeMysqlOptions {
  version?: string;
  /** Refuse the sign-in with this error. */
  refuse?: { code: number; message: string };
  /** Bytes sent instead of the greeting. */
  greeting?: Buffer;
  answer: (sql: string) => FakeAnswer;
}

export interface FakeMysql {
  port: number;
  queries: string[];
  logins: Array<{ user: string; database: string; authToken: Buffer }>;
  /** What the client sent after each LOCAL INFILE request. */
  infileReplies: Buffer[];
  close(): Promise<void>;
}

function lenenc(n: number): Buffer {
  if (n < 251) return Buffer.from([n]);
  if (n < 0x10000) return Buffer.from([0xfc, n & 0xff, (n >> 8) & 0xff]);
  const b = Buffer.alloc(4);
  b[0] = 0xfd;
  b.writeUIntLE(n, 1, 3);
  return b;
}

function rowPacket(values: Array<Buffer | string | number | null>): any {
  const parts: Buffer[] = [Buffer.alloc(4)];
  for (const v of values) {
    if (v === null) {
      parts.push(Buffer.from([0xfb]));
      continue;
    }
    const b = Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8');
    parts.push(lenenc(b.length), b);
  }
  const buf = Buffer.concat(parts);
  return new Packet(0, buf, 0, buf.length);
}

export async function startFakeMysql(opts: FakeMysqlOptions): Promise<FakeMysql> {
  const queries: string[] = [];
  const logins: FakeMysql['logins'] = [];
  const infileReplies: Buffer[] = [];
  const sockets = new Set<any>();
  const server = mysql.createServer();
  server.on('connection', (conn: any) => {
    sockets.add(conn.stream);
    conn.stream.on('close', () => sockets.delete(conn.stream));
    conn.on('error', () => undefined);
    if (opts.greeting) {
      conn.stream.write(opts.greeting);
      return;
    }
    conn.serverHandshake({
      protocolVersion: 10,
      serverVersion: opts.version ?? '8.0.36',
      connectionId: 1,
      statusFlags: 2,
      characterSet: 255,
      // No SSL flag: this server never offers TLS.
      capabilityFlags:
        Client.LONG_PASSWORD | Client.PROTOCOL_41 | Client.SECURE_CONNECTION | Client.PLUGIN_AUTH | Client.TRANSACTIONS | Client.CONNECT_WITH_DB | Client.LONG_FLAG,
      authCallback: (p: { user: string; database: string; authToken: Buffer }, cb: (err: unknown, mysqlError?: unknown) => void) => {
        logins.push({ user: p.user, database: p.database, authToken: p.authToken });
        conn.sequenceId = 2;
        cb(null, opts.refuse);
      },
    });
    const respond = (sql: string) => {
      queries.push(sql);
      conn.sequenceId = 1;
      const a = opts.answer(sql);
      if ('hang' in a) return;
      if ('raw' in a) {
        conn.stream.write(a.raw);
        return;
      }
      if ('ok' in a) return conn.writeOk();
      if ('error' in a) return conn.writeError({ code: a.error.code, message: a.error.message });
      if ('infile' in a) {
        const name = Buffer.from(a.infile);
        const buf = Buffer.concat([Buffer.alloc(4), Buffer.from([0xfb]), name]);
        conn.writePacket(new Packet(0, buf, 0, buf.length));
        // Record what the client sends back (a client that opens no file sends an empty packet), then refuse.
        conn.stream.once('data', (d: Buffer) => {
          infileReplies.push(Buffer.from(d));
          conn.sequenceId = 3;
          conn.writeError({ code: 1148, message: 'The used command is not allowed with this MySQL version' });
        });
        return;
      }
      conn.writeColumns(
        a.columns.map((c) => ({
          catalog: 'def', schema: '', table: '', orgTable: '', name: c.name, orgName: c.name,
          characterSet: c.charset ?? 255, columnLength: 1024, columnType: c.type ?? 253, flags: 0, decimals: 0,
        })),
      );
      for (const r of a.rows) conn.writePacket(rowPacket(r));
      conn.writeEof();
    };
    conn.on('query', respond);
    // mysql2's server side hands statements that start with SET to this event.
    conn.on('stmt_prepare', respond);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server._server.address() as AddressInfo).port;
  return {
    port,
    queries,
    logins,
    infileReplies,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * The real SafeDialer with loopback allowed (a local fake server stands in for a source). `plain: true` drops TLS,
 * for the fake server that cannot speak it; production code has no such switch.
 */
export class MysqlLoopbackDialer extends SafeDialer {
  checks = 0;

  constructor(private readonly plain = false) {
    super({ denyCidrs: '', warn: () => undefined, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  }

  isAllowedAddress(address: string): boolean {
    const bare = String(address).replace(/^\[|\]$/g, '');
    return bare === '127.0.0.1' || super.isAllowedAddress(address);
  }

  async check(host: string, port: number) {
    this.checks++;
    return super.check(host, port);
  }

  mysqlSsl(servername: string, tls: SourceTls = {}): MysqlSslOptions {
    return this.plain ? (undefined as unknown as MysqlSslOptions) : super.mysqlSsl(servername, tls);
  }
}

/** Quiets mysql2's "packets out of order" notes about the fake server's framing. */
export function quietMysql2Warnings(): jest.SpyInstance {
  // mysql2 prints it with console.error.
  const original = console.error;
  return jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('Warning: got packets out of order')) return;
    original(...args);
  });
}

// ── A fake database behind the fake server: the catalogue answers a MySQL session reads ──

export interface FakeTable {
  name: string;
  engine?: string;
  autoIncrement?: string;
  columns: Array<{
    name: string;
    columnType: string;
    dataType?: string;
    nullable?: boolean;
    default?: string | null;
    extra?: string;
    charLength?: number;
    precision?: number;
    scale?: number;
    dtPrec?: number;
    collation?: string;
  }>;
  indexes?: Array<{ name: string; unique: boolean; type?: string; cols: Array<{ name: string | null; subPart?: number; desc?: boolean }> }>;
  fks?: Array<{ name: string; cols: string[]; refTable: string; refCols: string[]; refSchema?: string; onUpdate?: string; onDelete?: string }>;
  /** Rows as the server sends them: one value per column, raw bytes or text, null for NULL. */
  data: Array<Array<Buffer | string | null>>;
}

export interface FakeDatabase {
  name: string;
  version?: string;
  tables: FakeTable[];
  views?: string[];
  /** STATISTICS has no EXPRESSION column (MySQL before 8.0.13, MariaDB). */
  noExpressionColumn?: boolean;
}

const hexNames = (sql: string) => [...sql.matchAll(/CONVERT\(X'([0-9a-f]*)' USING utf8mb4\)/g)].map((m) => Buffer.from(m[1], 'hex').toString('utf8'));
const text = (cols: string[], rows: Array<Array<string | number | null>>): FakeAnswer => ({ columns: cols.map((name) => ({ name })), rows });

/** The answer of a fake MySQL holding `db` to one statement of a migration session. */
export function catalogAnswer(db: FakeDatabase, sql: string): FakeAnswer {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (/^(?:SET |START TRANSACTION|ROLLBACK)/i.test(s)) return { ok: true };
  if (s === 'SELECT VERSION() AS version, DATABASE() AS db') return text(['version', 'db'], [[db.version ?? '8.0.36', db.name]]);
  if (s.startsWith('SELECT @@version_comment')) return text(['comment', 'ro', 'charset'], [['MySQL Community Server - GPL', '0', 'utf8mb4']]);
  if (s.includes('SUM(DATA_LENGTH + INDEX_LENGTH)')) return text(['bytes', 'tables', 'rows_est'], [[String(db.tables.length * 16384), String(db.tables.length), '0']]);
  if (s.includes('USER_PRIVILEGES')) return text(['n'], [['0']]);
  const names = hexNames(s);
  const picked = (t: FakeTable) => names.slice(1).includes(t.name);
  if (s.includes('FROM information_schema.TABLES WHERE') && s.includes('ORDER BY TABLE_NAME LIMIT')) {
    return text(
      ['name', 'rows_est', 'bytes', 'auto_inc', 'engine'],
      db.tables.map((t) => [t.name, String(t.data.length), String(16384 * (1 + t.data.length)), t.autoIncrement ?? null, t.engine ?? 'InnoDB']),
    );
  }
  if (s.includes('GROUP BY TABLE_NAME, INDEX_NAME')) {
    return text(['t', 'i', 'non_unique'], db.tables.flatMap((t) => (t.indexes ?? []).map((ix) => [t.name, ix.name, ix.unique ? '0' : '1'])));
  }
  if (s.includes('GROUP BY TABLE_NAME, REFERENCED_TABLE_NAME')) {
    return text(['t', 'r'], db.tables.flatMap((t) => (t.fks ?? []).map((fk) => [t.name, fk.refTable])));
  }
  const count = /^SELECT COUNT\(\*\) AS n FROM information_schema\.(\w+)/.exec(s);
  if (count) return text(['n'], [[count[1] === 'VIEWS' ? String(db.views?.length ?? 0) : '0']]);
  if (s.includes('AS name FROM information_schema.VIEWS')) return text(['name'], (db.views ?? []).map((v) => [v]));
  if (s.includes('FROM information_schema.COLUMNS')) {
    return text(
      ['t', 'name', 'pos', 'dflt', 'nullable', 'data_type', 'column_type', 'char_len', 'num_prec', 'num_scale', 'dt_prec', 'coll', 'extra'],
      db.tables.filter(picked).flatMap((t) =>
        t.columns.map((c, i) => [
          t.name, c.name, String(i + 1), c.default ?? null, c.nullable === false ? 'NO' : 'YES',
          c.dataType ?? c.columnType.replace(/\(.*$/, '').replace(/\s+unsigned$/, ''), c.columnType,
          c.charLength != null ? String(c.charLength) : null, c.precision != null ? String(c.precision) : null,
          c.scale != null ? String(c.scale) : null, c.dtPrec != null ? String(c.dtPrec) : null, c.collation ?? null, c.extra ?? '',
        ]),
      ),
    );
  }
  if (s.includes('FROM information_schema.STATISTICS')) {
    if (db.noExpressionColumn && s.includes('EXPRESSION AS expr')) return { error: { code: 1054, message: "Unknown column 'EXPRESSION' in 'field list'" } };
    return text(
      ['t', 'i', 'non_unique', 'seq', 'col', 'sub_part', 'coll', 'type', 'expr'],
      db.tables.filter(picked).flatMap((t) =>
        (t.indexes ?? []).flatMap((ix) =>
          ix.cols.map((c, i) => [t.name, ix.name, ix.unique ? '0' : '1', String(i + 1), c.name, c.subPart != null ? String(c.subPart) : null, c.desc ? 'D' : 'A', ix.type ?? 'BTREE', c.name === null ? '(`x` + 1)' : null]),
        ),
      ),
    );
  }
  if (s.includes('REFERENTIAL_CONSTRAINTS')) {
    return text(
      ['t', 'name', 'col', 'pos', 'ref_schema', 'ref_table', 'ref_col', 'on_update', 'on_delete'],
      db.tables.filter(picked).flatMap((t) =>
        (t.fks ?? []).flatMap((fk) => fk.cols.map((c, i) => [t.name, fk.name, c, String(i + 1), fk.refSchema ?? db.name, fk.refTable, fk.refCols[i], fk.onUpdate ?? 'NO ACTION', fk.onDelete ?? 'NO ACTION'])),
      ),
    );
  }
  const from = /FROM `((?:[^`]|``)+)`\.`((?:[^`]|``)+)`$/.exec(s);
  const table = from ? db.tables.find((t) => t.name === from[2].replace(/``/g, '`')) : undefined;
  if (table && /^SELECT (?:\/\*\+ MAX_EXECUTION_TIME\(\d+\) \*\/ )?MAX\(/.test(s)) {
    const checks = [...s.matchAll(/MAX\(`((?:[^`]|``)+)` NOT IN \(0, 1\)\) AS `(b\d+)`/g)];
    return text(
      checks.map((m) => m[2]),
      [checks.map((m) => {
        const i = table.columns.findIndex((c) => c.name === m[1].replace(/``/g, '`'));
        return table.data.some((r) => r[i] !== null && String(r[i]) !== '0' && String(r[i]) !== '1') ? '1' : '0';
      })],
    );
  }
  if (table && s.startsWith('SELECT COUNT(*) AS n')) return text(['n'], [[String(table.data.length)]]);
  if (table && s.startsWith('SELECT ')) {
    const selected = s.slice('SELECT '.length, s.lastIndexOf(' FROM ')).split(', ');
    // Each selected column by name (`col` or ST_AsText(`col`)), so a column the copy leaves out is not sent.
    const at = selected.map((expr) => {
      const m = /`((?:[^`]|``)+)`/.exec(expr);
      return m ? table.columns.findIndex((c) => c.name === m[1].replace(/``/g, '`')) : -1;
    });
    if (at.includes(-1)) return { error: { code: 1054, message: `fake server: unknown column in ${s.slice(0, 120)}` } };
    return {
      columns: selected.map((name) => ({ name, charset: 63 })),
      rows: table.data.map((r) => at.map((i) => r[i])),
    };
  }
  return { error: { code: 1064, message: `fake server cannot answer: ${s.slice(0, 120)}` } };
}
