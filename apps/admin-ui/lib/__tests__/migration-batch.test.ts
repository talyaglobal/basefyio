import { createElement, type ReactElement } from 'react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  batchCounts,
  batchDatabases,
  batchPickBlocker,
  batchProgressText,
  batchProjectNames,
  batchSizeText,
  documentBatchProposal,
  interruptibleSleep,
  isDocumentBatch,
  MAX_WAIT_MS,
  newBatch,
  pickedDatabases,
  retryDelayMs,
  runMigrationBatch,
  setPickedMany,
  supportsBatch,
  togglePicked,
  updateItem,
  type BatchDeps,
  type BatchJobEnd,
  type BatchState,
  type DocumentSourceCheck,
} from '../migration-batch';
import { changeDatabase, listChoice, pickDatabase, type DatabaseChoice } from '../migration-databases';
import type { DatabaseListResult, MigrationProposal } from '../types';
import { MigrationBatchPlan, MigrationBatchProgress } from '../../components/migration-batch-progress';
import { MigrationDatabaseList } from '../../components/migration-database-list';
import migration from '../../messages/en/migration.json';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tSize = createTranslator({ locale: 'en', messages: { migration }, namespace: 'migration' });
const tProgress = createTranslator({ locale: 'en', messages: { migration }, namespace: 'migration.batchProgress' });
const tBlockers = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.blockers' });
/** The components read the English catalog, as they do on a page. */
const english = (element: ReactElement) =>
  renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: 'en', messages: { migration }, children: element }));

const MB = 1024 * 1024;
const list = (databases: DatabaseListResult['databases']): DatabaseListResult => ({
  valid: true,
  chooseDatabase: true,
  host: 'db.example.com',
  databases,
  databaseLimit: 200,
  moreDatabases: false,
  warnings: [],
  tls: { verified: true },
});
const choice = (source: DatabaseChoice['source'] = 'postgres'): DatabaseChoice =>
  listChoice(
    source,
    list([
      { name: 'crm', sizeBytes: 40 * MB },
      { name: 'shop', sizeBytes: 8 * MB },
      { name: 'logs', sizeBytes: null },
    ]),
  );

describe('the pick of several databases', () => {
  it('is offered for PostgreSQL, MySQL, SQL Server, MongoDB and Couchbase, not Appwrite', () => {
    expect(['postgres', 'mysql', 'mssql', 'mongodb', 'couchbase'].every((s) => supportsBatch(s as DatabaseChoice['source']))).toBe(true);
    expect(supportsBatch('appwrite')).toBe(false);
    expect(isDocumentBatch('mongodb') && isDocumentBatch('couchbase')).toBe(true);
    expect(['postgres', 'mysql', 'mssql'].some((s) => isDocumentBatch(s as 'postgres'))).toBe(false);
  });

  it('says bucket for Couchbase', () => {
    const c = setPickedMany(choice('couchbase'), ['crm'], true);
    expect(batchPickBlocker(c, '', tBlockers)).toBe('Continue with crm, or pick more buckets.');
    expect(batchPickBlocker({ ...c, pickedMany: [] }, '', tBlockers)).toBe('Choose a bucket to migrate.');
    expect(batchSizeText([{ name: 'a', sizeBytes: MB }, { name: 'b', sizeBytes: MB }], tSize, 'bucket')).toMatch(/^2 buckets, 2.0 MB/);
  });

  it('ticks, unticks, selects all and clears, in the list order', () => {
    const c = choice();
    expect(c.pickedMany).toEqual([]);
    expect(togglePicked(c, 'other', true)).toBe(c);
    const two = togglePicked(togglePicked(c, 'logs', true), 'crm', true);
    expect(two.pickedMany).toEqual(['crm', 'logs']);
    expect(pickedDatabases(two).map((d) => d.name)).toEqual(['crm', 'logs']);
    expect(togglePicked(two, 'logs', false).pickedMany).toEqual(['crm']);
    const all = setPickedMany(c, c.databases.map((d) => d.name), true);
    expect(all.pickedMany).toEqual(['crm', 'shop', 'logs']);
    expect(setPickedMany(all, ['crm', 'shop', 'logs'], false).pickedMany).toEqual([]);
    // "Change database" keeps the ticks.
    expect(changeDatabase(pickDatabase(two, 'crm')).pickedMany).toEqual(['crm', 'logs']);
  });

  it('is a run over several with two or more ticked, on its own source, while no single database is picked', () => {
    const c = choice();
    const one = togglePicked(c, 'crm', true);
    const two = togglePicked(one, 'shop', true);
    expect(batchDatabases(one, 'postgres')).toBeNull();
    expect(batchDatabases(two, 'postgres')!.map((d) => d.name)).toEqual(['crm', 'shop']);
    expect(batchDatabases(two, 'mysql')).toBeNull();
    expect(batchDatabases(pickDatabase(two, 'crm'), 'postgres')).toBeNull();
    expect(batchDatabases(null, 'postgres')).toBeNull();
    const mongo = setPickedMany(choice('mongodb'), ['crm', 'shop'], true);
    expect(batchDatabases(mongo, 'mongodb')?.map((d) => d.name)).toEqual(['crm', 'shop']);
    expect(batchDatabases(mongo, 'couchbase')).toBeNull();
    const appwrite = setPickedMany(choice('appwrite'), ['crm', 'shop'], true);
    expect(batchDatabases(appwrite, 'appwrite')).toBeNull();
  });

  it('blocks Start until two are ticked and a typed prefix has two characters', () => {
    const c = choice('mysql');
    expect(batchPickBlocker(c, '', tBlockers)).toBe('Choose a database to migrate.');
    expect(batchPickBlocker(togglePicked(c, 'crm', true), '', tBlockers)).toBe('Continue with crm, or pick more databases.');
    const two = setPickedMany(c, ['crm', 'shop'], true);
    expect(batchPickBlocker(two, '', tBlockers)).toBe('');
    expect(batchPickBlocker(two, 'a', tBlockers)).toBe('Name the target project.');
    expect(batchPickBlocker(two, 'acme', tBlockers)).toBe('');
  });

  it('sums the listed sizes and estimates the copy time', () => {
    const c = choice();
    expect(batchSizeText(pickedDatabases(setPickedMany(c, ['crm', 'shop'], true)), tSize)).toBe('2 databases, 48.0 MB, about 15 s of copying');
    expect(batchSizeText(pickedDatabases(setPickedMany(c, ['crm', 'logs'], true)), tSize)).toBe('2 databases, 40.0 MB known (1 size unknown)');
    expect(batchSizeText([{ name: 'a', sizeBytes: null }, { name: 'b', sizeBytes: null }], tSize)).toBe('2 databases, size unknown');
  });
});

describe('project names', () => {
  it('are <prefix>-<database>, or the database name without a prefix', () => {
    expect(batchProjectNames('acme', ['crm', 'shop'])).toEqual(['acme-crm', 'acme-shop']);
    expect(batchProjectNames('  ', ['crm', 'shop'])).toEqual(['crm', 'shop']);
  });

  it('fit 2 to 64 characters and lose control characters', () => {
    expect(batchProjectNames('', ['a'])).toEqual(['a-db']);
    expect(batchProjectNames('x\ty', ['a\nb'])).toEqual(['x y-a b']);
    const [long] = batchProjectNames('p'.repeat(40), ['d'.repeat(40)]);
    expect(long.length).toBe(64);
  });

  it('are unique among themselves and the team, ignoring case', () => {
    expect(batchProjectNames('', ['Shop', 'shop', 'crm'], ['CRM'])).toEqual(['Shop', 'shop-2', 'crm-2']);
    const names = batchProjectNames('p'.repeat(40), ['d'.repeat(40), 'd'.repeat(41)]);
    expect(names[1]).toMatch(/-2$/);
    expect(names[1].length).toBeLessThanOrEqual(64);
  });
});

describe('the run state', () => {
  it('counts what ended and writes the overall line', () => {
    let s = newBatch(['a', 'b', 'c', 'd'], ['p-a', 'p-b', 'p-c', 'p-d']);
    expect(s.items.map((i) => i.status)).toEqual(['waiting', 'waiting', 'waiting', 'waiting']);
    s = updateItem(s, 0, { status: 'done' });
    s = updateItem(s, 1, { status: 'failed', error: 'x' });
    s = updateItem(s, 3, { status: 'cancelled' });
    expect(batchCounts(s)).toEqual({ total: 4, done: 1, failed: 1, cancelled: 1, waiting: 1 });
    expect(batchProgressText(s, tProgress)).toBe('1 of 4 done · 1 failed · 1 not run');
  });
});

describe('waiting for a busy server', () => {
  const err = (status: number | undefined, message: string) => Object.assign(new Error(message), status ? { status } : {});
  it('waits on the team lock, the rate limits and full slots; never on a final answer', () => {
    expect(retryDelayMs(err(409, 'A migration is already running for this team.'), 0)).toBe(10_000);
    expect(retryDelayMs(err(503, 'Try again shortly.'), 0)).toBe(10_000);
    expect(retryDelayMs(err(429, 'Too many migrations started. Try again in 10 minutes.'), 0)).toBe(60_000);
    expect(retryDelayMs(err(429, 'Too many connection checks. Try again in a minute.'), 0)).toBe(20_000);
    expect(retryDelayMs(err(429, 'This team has checked 20 different source servers today. Try again tomorrow.'), 0)).toBeNull();
    expect(retryDelayMs(err(400, 'A project with this name already exists in this team'), 0)).toBeNull();
    expect(retryDelayMs(err(undefined, 'Failed to fetch'), 0)).toBeNull();
    expect(retryDelayMs(err(409, 'busy'), MAX_WAIT_MS)).toBeNull();
  });

  it('sleeps no longer than asked, and ends early once stopped', async () => {
    let stop = false;
    const t0 = Date.now();
    setTimeout(() => (stop = true), 30);
    await interruptibleSleep(5_000, () => stop);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
});

/** A fake server: per database, what validate, start and the job do. */
function fakeDeps(opts: {
  tables?: Record<string, number>;
  problems?: Record<string, string>;
  validateErrors?: Record<string, Error[]>;
  startErrors?: Record<string, Error[]>;
  ends?: Record<string, BatchJobEnd>;
  stopAfterStart?: string;
}) {
  const calls: string[] = [];
  const states: BatchState[] = [];
  const slept: number[] = [];
  let stopped = false;
  const deps: BatchDeps = {
    t,
    async validate(db) {
      calls.push(`validate ${db}`);
      const e = opts.validateErrors?.[db]?.shift();
      if (e) throw e;
      const problem = opts.problems?.[db];
      return { tables: opts.tables?.[db] ?? 3, ...(problem ? { problem } : {}) };
    },
    async start(db, name) {
      calls.push(`start ${db} as ${name}`);
      const e = opts.startErrors?.[db]?.shift();
      if (e) throw e;
      if (opts.stopAfterStart === db) stopped = true;
      return { jobId: `job-${db}`, projectId: `id-${db}`, projectName: name };
    },
    async follow(jobId, _i, onPercent) {
      calls.push(`follow ${jobId}`);
      onPercent(50);
      if (stopped) return { kind: 'stopped' };
      return opts.ends?.[jobId.slice(4)] ?? { kind: 'completed', issues: 0 };
    },
    onChange: (s) => states.push(s),
    stopped: () => stopped,
    sleep: async (ms) => {
      slept.push(ms);
    },
    redact: (text) => text.replace(/hunter2/g, '[redacted]'),
  };
  return { deps, calls, states, slept };
}

describe('runMigrationBatch', () => {
  const start = () => newBatch(['crm', 'shop', 'logs'], ['acme-crm', 'acme-shop', 'acme-logs']);

  it('tests, starts and follows each database in turn, one at a time', async () => {
    const { deps, calls, states } = fakeDeps({});
    const end = await runMigrationBatch(start(), deps);
    expect(calls).toEqual([
      'validate crm', 'start crm as acme-crm', 'follow job-crm',
      'validate shop', 'start shop as acme-shop', 'follow job-shop',
      'validate logs', 'start logs as acme-logs', 'follow job-logs',
    ]);
    expect(end.finished).toBe(true);
    expect(end.items.map((i) => [i.status, i.projectId, i.percent])).toEqual([
      ['done', 'id-crm', 100], ['done', 'id-shop', 100], ['done', 'id-logs', 100],
    ]);
    // While the first runs, the others wait.
    const firstRunning = states.find((s) => s.items[0].status === 'running')!;
    expect(firstRunning.items.slice(1).map((i) => i.status)).toEqual(['waiting', 'waiting']);
  });

  it('goes on after a failure, a refusal or an empty database, and redacts what it records', async () => {
    const refused = Object.assign(new Error('A project with this name already exists in this team'), { status: 400 });
    const { deps } = fakeDeps({
      tables: { logs: 0 },
      startErrors: { crm: [refused] },
      ends: { shop: { kind: 'failed', error: 'password hunter2 rejected' } },
    });
    const end = await runMigrationBatch(start(), deps);
    expect(end.items.map((i) => i.status)).toEqual(['failed', 'failed', 'failed']);
    expect(end.items[0].error).toBe('A project with this name already exists in this team');
    expect(end.items[1].error).toBe('password [redacted] rejected');
    expect(end.items[2].error).toBe('This database has no tables to copy.');
    expect(batchProgressText(end, tProgress)).toBe('0 of 3 done · 3 failed');
  });

  it('records a database that needs a review without starting it, and goes on', async () => {
    const { deps, calls } = fakeDeps({ problems: { crm: 'Needs a manual review: too big hunter2.' }, tables: { logs: 0 } });
    deps.noun = 'bucket';
    deps.unitsNoun = 'collections';
    const end = await runMigrationBatch(start(), deps);
    expect(calls).not.toContain('start crm as acme-crm');
    expect(calls).toContain('start shop as acme-shop');
    expect(end.items.map((i) => i.status)).toEqual(['failed', 'done', 'failed']);
    expect(end.items[0].error).toBe('Needs a manual review: too big [redacted].');
    expect(end.items[2].error).toBe('This bucket has no collections to copy.');
  });

  it('waits while the previous job still holds the team lock, then starts', async () => {
    const busy = Object.assign(new Error('A migration is already running for this team.'), { status: 409 });
    const limited = Object.assign(new Error('Too many migrations started. Try again in 10 minutes.'), { status: 429 });
    const { deps, calls, slept, states } = fakeDeps({ startErrors: { shop: [busy, limited] } });
    const end = await runMigrationBatch(start(), deps);
    expect(slept).toEqual([10_000, 60_000]);
    expect(calls.filter((c) => c.startsWith('start shop'))).toHaveLength(3);
    expect(states.some((s) => /Waiting for the server: Too many migrations started/.test(s.items[1].note ?? ''))).toBe(true);
    expect(end.items[1].status).toBe('done');
  });

  it('gives up waiting after the longest wait and records the busy answer', async () => {
    const busy = () => Object.assign(new Error('A migration is already running for this team.'), { status: 409 });
    const { deps } = fakeDeps({ validateErrors: { crm: Array.from({ length: 200 }, busy) } });
    const end = await runMigrationBatch(start(), deps);
    expect(end.items[0].status).toBe('failed');
    expect(end.items[0].error).toMatch(/already running/);
    expect(end.items[1].status).toBe('done');
  });

  it('stops: the running job is cancelled and the rest are not started', async () => {
    const { deps, calls } = fakeDeps({ stopAfterStart: 'shop' });
    const end = await runMigrationBatch(start(), deps);
    expect(end.items.map((i) => i.status)).toEqual(['done', 'cancelled', 'cancelled']);
    expect(end.items[1].note).toMatch(/project is deleted/);
    expect(end.items[2].note).toMatch(/Not started/);
    expect(calls).not.toContain('validate logs');
  });
});

describe('MigrationBatchProgress and MigrationBatchPlan', () => {
  it('lists every database with its status, project link and error, and the overall count', () => {
    let s = newBatch(['crm', 'shop', 'logs'], ['acme-crm', 'acme-shop', 'acme-logs']);
    s = updateItem(s, 0, { status: 'done', projectId: 'p1', percent: 100 });
    s = updateItem(s, 1, { status: 'running', percent: 42, projectId: 'p2', jobId: 'j2' });
    let html = english(createElement(MigrationBatchProgress, { state: s, running: true }));
    expect(html).toContain('1 of 3 done');
    expect(html).toContain('href="/dashboard/projects/p1"');
    expect(html).not.toContain('href="/dashboard/projects/p2"');
    expect(html).toContain('42%');
    expect(html).toMatch(/Keep this window open/);
    s = updateItem(s, 1, { status: 'failed', error: 'Connection refused' });
    s = { ...updateItem(s, 2, { status: 'done', projectId: 'p3' }), finished: true };
    html = english(createElement(MigrationBatchProgress, { state: s, running: false }));
    expect(html).toContain('2 of 3 done · 1 failed');
    expect(html).toContain('Connection refused');
    expect(html).not.toMatch(/Keep this window open/);
  });

  it('says what a run over several creates before Start', () => {
    const html = english(
      createElement(MigrationBatchPlan, {
        databases: [{ name: 'crm', sizeBytes: MB }, { name: 'shop', sizeBytes: null }],
        projectNames: ['acme-crm', 'acme-shop'],
      }),
    );
    expect(html).toContain('All tables of every picked database are copied');
    expect(html).toContain('acme-crm');
    expect(html).toContain('acme-shop');
    expect(html).toContain('2 new projects');
    expect(html).not.toMatch(/proposed layout/);
  });

  it('says before Start that MongoDB and Couchbase use the proposed layout, unreviewed', () => {
    const html = english(
      createElement(MigrationBatchPlan, {
        databases: [{ name: 'travel', sizeBytes: MB }, { name: 'beer', sizeBytes: MB }],
        projectNames: ['travel', 'beer'],
        noun: 'bucket',
        documents: true,
      }),
    );
    expect(html).toContain('All collections of every picked bucket are copied');
    expect(html).toContain('2 buckets, 2.0 MB');
    expect(html).toContain('The proposed layout is used for every collection of every bucket');
    expect(html).toContain('pick a bucket on its own to review it');
  });
});

describe('documentBatchProposal: the proposal of a MongoDB database or Couchbase bucket in a run over several', () => {
  const proposal = (over: Partial<MigrationProposal> = {}): MigrationProposal => ({
    version: 1,
    source: 'mongodb',
    target: 'NOSQL',
    sampled: { users: 10, orders: 10 },
    units: [
      { source: 'users', as: 'collection', target: 'users', fields: [] },
      { source: 'orders', as: 'collection', target: 'orders', fields: [] },
    ],
    notMigrated: [],
    estimate: { rows: 200, bytes: 2 * MB, seconds: 10 },
    createdAt: '2026-12-21T00:00:00.000Z',
    ...over,
  });
  const check = (over: Partial<DocumentSourceCheck> = {}): DocumentSourceCheck => ({
    collections: [
      { unit: 'users', kind: 'collection', estimatedRows: 100, estimatedBytes: MB },
      { unit: 'orders', kind: 'collection', estimatedRows: 100, estimatedBytes: MB },
    ],
    proposal: proposal(),
    tooLarge: false,
    sizeBytes: 2 * MB,
    maxSourceBytes: 10 * MB,
    ...over,
  });

  it('approves every collection, exactly as a single pick with all ticked and Approve pressed', () => {
    const got = documentBatchProposal(check(), t);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.proposal.units.map((u) => [u.source, u.target, u.skip])).toEqual([
      ['users', 'users', false],
      ['orders', 'orders', false],
    ]);
    expect(got.summary).toMatchObject({ collections: 2, documents: 200, bytes: 2 * MB });
  });

  it('goes on with what every database has: views, indexes, users, documents a sample found unfit', () => {
    const notMigrated = [
      { kind: 'view', count: 2, reason: 'Views are not migrated; the collections they read are.', ids: ['v1', 'v2'] },
      { kind: 'database user', count: 0, reason: 'Database users and their roles are not migrated.' },
      { kind: 'index', count: 3, reason: 'Couchbase indexes are not migrated.' },
      { kind: 'feature', count: 1, reason: 'Eventing functions are not migrated.' },
      { kind: 'document', name: 'users', count: 1, reason: '1 of 10 sampled documents in users would be skipped.' },
    ];
    expect(documentBatchProposal(check({ proposal: proposal({ notMigrated }) }), t).ok).toBe(true);
  });

  it('needs a manual review when whole collections or files would be left out', () => {
    const unreadable = documentBatchProposal(
      check({
        proposal: proposal({
          notMigrated: [{ kind: 'collection', name: 'inventory.events', count: 1, reason: 'It cannot be read without an index: create one.' }],
        }),
      }),
      t,
      'bucket',
    );
    expect(unreadable).toEqual({
      ok: false,
      reason:
        'Needs a manual review: some of its data would not be migrated (inventory.events: It cannot be read without an index: create one). Pick this bucket on its own to review it.',
    });
    const timeseries = documentBatchProposal(
      check({ proposal: proposal({ notMigrated: [{ kind: 'collection', count: 1, reason: 'Time-series collections are not migrated.', ids: ['metrics'] }] }) }),
      t,
    );
    expect(timeseries.ok ? '' : timeseries.reason).toMatch(/^Needs a manual review: .*\(metrics: Time-series collections are not migrated\)\. Pick this database on its own/);
    const files = documentBatchProposal(
      check({ proposal: proposal({ notMigrated: [{ kind: 'file bucket', name: 'fs', count: 4, reason: 'GridFS files are not migrated.' }] }) }),
      t,
    );
    expect(files.ok).toBe(false);
  });

  it('needs a manual review over the size limit, whether the server says so or the collections add up past it', () => {
    const big = documentBatchProposal(check({ tooLarge: true, sizeBytes: 20 * MB }), t);
    expect(big.ok ? '' : big.reason).toBe(
      "Needs a manual review: it holds 20.0 MB, above this team's limit of 10.0 MB, so collections have to be unticked. Pick this database on its own to review it.",
    );
    expect(documentBatchProposal(check({ maxSourceBytes: MB + 1 }), t).ok).toBe(false);
    expect(documentBatchProposal(check({ maxSourceBytes: null }), t).ok).toBe(true);
  });

  it('needs a manual review when the proposal does not match its collections; nothing is guessed', () => {
    const units = proposal().units;
    const bad = [
      proposal({ units: [units[0], { ...units[1], as: 'table' }] }),
      proposal({ units: [units[0], { ...units[1], target: 'USERS' }] }),
      proposal({ units: [units[0]] }),
      proposal({ units: [...units, { source: 'ghost', as: 'collection', target: 'ghost', fields: [] }] }),
      proposal({ target: 'RELATIONAL' }),
    ];
    for (const p of bad) {
      const got = documentBatchProposal(check({ proposal: p }), t);
      expect(got.ok ? '' : got.reason).toMatch(/cannot be approved as it is/);
    }
  });

  it('lets an empty database through to the run, which records it as having no collections', () => {
    const got = documentBatchProposal(check({ collections: [], proposal: proposal({ units: [] }) }), t);
    expect(got.ok).toBe(true);
  });
});

describe('MigrationDatabaseList with several picks', () => {
  const noop = () => undefined;
  const multi = { onToggle: noop, onSetMany: noop, onContinue: noop };
  const render = (c: DatabaseChoice, withMulti = true) =>
    english(createElement(MigrationDatabaseList, { choice: c, onPick: noop, onChange: noop, ...(withMulti ? { multi } : {}) }));

  it('ticks with checkboxes, offers Select all and Clear, and sums the pick', () => {
    const html = render(setPickedMany(choice(), ['crm', 'shop'], true));
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).not.toContain('type="radio"');
    expect(html).toContain('Select all');
    expect(html).toContain('Clear');
    expect(html).toContain('2 selected: 2 databases, 48.0 MB');
    expect(html).not.toContain('Continue with');
  });

  it('goes on with one ticked database as a single pick', () => {
    expect(render(togglePicked(choice(), 'shop', true))).toContain('Continue with shop');
  });

  it('ticks buckets for Couchbase, and says how MongoDB and Couchbase go on', () => {
    const html = render(setPickedMany(choice('couchbase'), ['crm', 'shop'], true));
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain('Choose the buckets to migrate');
    expect(html).toContain('3 buckets on db.example.com');
    expect(html).toContain('every collection in the proposed layout');
    expect(html).toContain('2 selected: 2 buckets, 48.0 MB');
    expect(render(choice('mongodb'))).toContain('Tick one to review its collections and proposal');
  });

  it('keeps one radio per database without several picks', () => {
    const html = render(choice('mongodb'), false);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('Pick one database per migration');
  });
});
