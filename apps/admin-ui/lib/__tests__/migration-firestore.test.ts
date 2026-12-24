import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  approvedProposal,
  collectionsAsTables,
  dataNotMigrated,
  firestorePlanLines,
  firestoreResultLines,
  keyFileSecrets,
  notMigratedLines,
  readKeyFile,
  summarizeProposal,
  unitKey,
} from '../firestore-migration';
import { appendConsoleLines, redactSecrets } from '../migration-console';
import { normalizeImportProgressData, type FirestoreCollectionInfo, type MigrationProposal } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });

const PEM_BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7exampleexampleexample';
const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${PEM_BODY}\n-----END PRIVATE KEY-----\n`;
const keyJson = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'service_account',
    project_id: 'demo-shop',
    private_key_id: 'abc',
    private_key: PRIVATE_KEY,
    client_email: 'reader@demo-shop.iam.gserviceaccount.com',
    token_uri: 'https://attacker.example/token',
    ...extra,
  });

const collections: FirestoreCollectionInfo[] = [
  { unit: 'users', kind: 'collection', estimatedRows: 120, estimatedBytes: 40_000 },
  { unit: 'users/{}/orders', kind: 'subcollection', parent: 'users', estimatedRows: 300, estimatedBytes: 90_000 },
  { unit: 'products', kind: 'collection', estimatedRows: 80, estimatedBytes: 20_000 },
];

const proposal: MigrationProposal = {
  version: 1,
  source: 'firestore',
  target: 'NOSQL',
  sampled: { users: 20, 'users/{}/orders': 20, products: 20 },
  units: [
    { source: 'users', as: 'collection', target: 'users', fields: [] },
    { source: 'users/{}/orders', as: 'collection', target: 'users_orders', parent: { unit: 'users', path: '_parent' }, fields: [] },
    { source: 'products', as: 'collection', target: 'products', fields: [] },
  ],
  notMigrated: [{ kind: 'security rules', count: 1, reason: 'Rules are not read.' }],
  estimate: { bytes: 150_000, rows: 500, seconds: 50 },
  createdAt: '2026-12-19T00:00:00.000Z',
};

describe('readKeyFile', () => {
  it('reads the three fields it needs and nothing else', () => {
    const r = readKeyFile(keyJson());
    expect(r).toEqual({
      ok: true,
      key: { projectId: 'demo-shop', clientEmail: 'reader@demo-shop.iam.gserviceaccount.com', privateKey: PRIVATE_KEY },
    });
  });

  it('refuses what is not a service account key', () => {
    for (const text of [
      'not json',
      '[]',
      'null',
      keyJson({ type: 'authorized_user' }),
      keyJson({ private_key: 'nope' }),
      keyJson({ project_id: '' }),
      keyJson({ client_email: 7 }),
      keyJson({ padding: 'x'.repeat(17 * 1024) }),
    ]) {
      expect(readKeyFile(text)).toEqual({ ok: false });
    }
    // What the dialog shows then.
    expect(migrationScreen.firestore.notAKey).toMatch(/not a service account key/);
  });
});

describe('key redaction', () => {
  it('blanks the file, the key and its body lines in console text', () => {
    const text = keyJson();
    const parsed = readKeyFile(text);
    if (!parsed.ok) throw new Error('fixture');
    const secrets = keyFileSecrets(text, parsed.key);
    const leaks = [text, PRIVATE_KEY, PRIVATE_KEY.replace(/\n/g, '\\n'), `the server said: ${PEM_BODY}`];
    for (const leak of leaks) {
      const out = redactSecrets(leak, secrets);
      expect(out).not.toContain(PEM_BODY);
    }
    const lines = appendConsoleLines([], [{ level: 'error', text: `bad key ${PRIVATE_KEY}` }], {
      nextId: 0,
      at: 0,
      secrets,
    });
    expect(lines[0].text).not.toContain(PEM_BODY);
  });

  it('holds only the file when it is not a key', () => {
    expect(keyFileSecrets('garbage-file-text', null)).toEqual(['garbage-file-text']);
  });
});

describe('collections and the approved proposal', () => {
  it('groups collections by their root for the picker', () => {
    const rows = collectionsAsTables(collections);
    expect(rows.map((r) => [r.schema, r.name, r.rows])).toEqual([
      ['users', 'users', 120],
      ['users', 'users/{}/orders', 300],
      ['products', 'products', 80],
    ]);
    expect(rows.every((r) => r.references.length === 0 && r.primaryKey === null)).toBe(true);
  });

  it('marks unticked units as skipped and keeps the rest', () => {
    const selected = new Set([unitKey('users'), unitKey('products')]);
    const approved = approvedProposal(proposal, selected);
    expect(approved.units.map((u) => [u.source, !!u.skip])).toEqual([
      ['users', false],
      ['users/{}/orders', true],
      ['products', false],
    ]);
    expect(proposal.units.some((u) => u.skip)).toBe(false);
    // What discovery could not reach goes back with its codes, so the run can report it.
    const withGaps = { ...proposal, notMigrated: [...proposal.notMigrated, { kind: 'subcollection', code: 'too-deep', count: 1, reason: 'x' }] };
    expect(approvedProposal(withGaps, selected).notMigrated).toEqual(withGaps.notMigrated);
  });

  it('sums the selected units and scales the time estimate', () => {
    const selected = new Set([unitKey('users'), unitKey('users/{}/orders')]);
    expect(summarizeProposal(proposal, collections, selected)).toEqual({
      collections: 2,
      documents: 420,
      bytes: 130_000,
      seconds: 42,
    });
    const unknown = [...collections, { unit: 'logs', kind: 'collection' as const, estimatedRows: null, estimatedBytes: null }];
    const s = summarizeProposal(proposal, unknown, new Set([unitKey('logs'), unitKey('users')]));
    expect(s.documents).toBeNull();
    expect(s.seconds).toBeNull();
  });
});

describe('console lines', () => {
  it('writes the plan with only the approved units', () => {
    const approved = approvedProposal(proposal, new Set([unitKey('users')]));
    const lines = firestorePlanLines({
      projectId: 'demo-shop',
      targetName: 'shop',
      proposal: approved,
      summary: summarizeProposal(proposal, collections, new Set([unitKey('users')])),
    }, t);
    const text = lines.map((l) => l.text).join('\n');
    expect(text).toContain('users → users');
    expect(text).not.toContain('users_orders');
    expect(text).toMatch(/security rules are not migrated/);
    expect(text).toMatch(/Realtime is switched on/);
  });

  it('reports what did not come across, with a few ids', () => {
    const lines = notMigratedLines([
      { kind: 'document', name: 'users', count: 7, reason: 'larger than 1 MB', ids: ['users/a', 'users/b'] },
    ], t);
    expect(lines[0]).toEqual({ level: 'step', text: 'Not migrated' });
    expect(lines[1].level).toBe('warn');
    expect(lines[1].text).toContain('users: document, 7: larger than 1 MB (users/a, users/b, …)');
    expect(notMigratedLines([], t)).toEqual([]);
    // An unknown count (0) is not printed as "0".
    const unknown = notMigratedLines([{ kind: 'subcollection', code: 'unsampled-parents', count: 0, reason: 'not found' }], t);
    expect(unknown[1].text).toBe('subcollection: not found');
  });

  it('counts lost data but not the security rules entry', () => {
    expect(dataNotMigrated(undefined)).toBe(0);
    expect(dataNotMigrated(proposal.notMigrated)).toBe(0);
    expect(dataNotMigrated([...proposal.notMigrated, { kind: 'field', count: 3, reason: 'x' }])).toBe(3);
  });

  it('turns the stored report into result lines', () => {
    const progress = normalizeImportProgressData({
      source: 'firestore',
      database: { tables: 2, rows: 410, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [
        { table: 'users', sourceRows: 120, importedRows: 120, destinationRows: 120 },
        { table: 'users_orders', sourceRows: 300, importedRows: 290, destinationRows: 290, note: '10 documents skipped' },
      ],
      notMigrated: [
        { kind: 'security rules', count: 1, reason: 'Rules are not read.' },
        { kind: 'document', name: 'users/{}/orders', count: 10, reason: 'larger than 1 MB', ids: ['users/u1/orders/o1'] },
        { bogus: true },
      ],
    } as any);
    expect(progress.notMigrated?.length).toBe(2);
    const lines = firestoreResultLines(progress, t);
    const text = lines.map((l) => l.text).join('\n');
    expect(text).toContain('Collections (2)');
    expect(text).toContain('users_orders: source 300 · copied 290 · here 290 (10 documents skipped)');
    expect(text).toContain('users/u1/orders/o1');
    expect(lines.at(-1)).toEqual({ level: 'success', text: 'Migration finished: 2 collections, 410 documents' });
  });
});
