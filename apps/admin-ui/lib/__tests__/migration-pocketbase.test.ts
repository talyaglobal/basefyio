import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_POCKETBASE_FORM,
  pocketbaseConnectionDisplay,
  pocketbaseConnectionInput,
  pocketbaseConnectionProblem,
  pocketbaseConnectionSecrets,
  pocketbaseImportBody,
  pocketbasePlanLines,
  pocketbaseValidationLines,
  type PocketbaseForm,
} from '../pocketbase-migration';
import { redactSecrets } from '../migration-console';
import { summarizeSelection } from '../migration-tables';
import type { PocketbaseValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const form = (over: Partial<PocketbaseForm> = {}): PocketbaseForm => ({
  ...EMPTY_POCKETBASE_FORM,
  url: 'https://pb.example.com',
  email: 'admin@example.com',
  password: 'S3cret!pass',
  ...over,
});

describe('the PocketBase form', () => {
  it('starts empty, in superuser mode', () => {
    expect(EMPTY_POCKETBASE_FORM.mode).toBe('password');
    expect(pocketbaseConnectionProblem(EMPTY_POCKETBASE_FORM, tProblems)).toBe('Enter the PocketBase URL.');
  });

  it('needs an https:// URL without a login, query or fragment', () => {
    expect(pocketbaseConnectionProblem(form(), tProblems)).toBe('');
    expect(pocketbaseConnectionProblem(form({ url: 'https://pb.example.com:8443/base/' }), tProblems)).toBe('');
    expect(pocketbaseConnectionProblem(form({ url: 'http://pb.example.com' }), tProblems)).toMatch(/https:\/\//);
    expect(pocketbaseConnectionProblem(form({ url: 'pb.example.com' }), tProblems)).toMatch(/https:\/\/host/);
    expect(pocketbaseConnectionProblem(form({ url: 'https://u:p@pb.example.com' }), tProblems)).toMatch(/without a login/);
    expect(pocketbaseConnectionProblem(form({ url: 'https://pb.example.com/?x=1' }), tProblems)).toMatch(/query/);
    expect(pocketbaseConnectionProblem(form({ url: 'https://pb.example.com/_/#/collections' }), tProblems)).toMatch(/fragment/);
    expect(pocketbaseConnectionProblem(form({ url: `https://pb.example.com/${'a'.repeat(600)}` }), tProblems)).toMatch(/https:\/\/host/);
  });

  it('needs the email and password, or the token', () => {
    expect(pocketbaseConnectionProblem(form({ email: ' ' }), tProblems)).toMatch(/email and password/);
    expect(pocketbaseConnectionProblem(form({ password: '' }), tProblems)).toMatch(/email and password/);
    expect(pocketbaseConnectionProblem(form({ mode: 'token' }), tProblems)).toBe('Enter the API token.');
    expect(pocketbaseConnectionProblem(form({ mode: 'token', token: 'pbtok.a.b' }), tProblems)).toBe('');
    expect(pocketbaseConnectionProblem(form({ caCertificate: 'x'.repeat(17 * 1024) }), tProblems)).toMatch(/16 KB/);
  });

  it('sends the login or the token, never both, and the certificate options only when set', () => {
    expect(pocketbaseConnectionInput(form({ url: ' https://pb.example.com ', token: 'left-over' }))).toEqual({
      url: 'https://pb.example.com',
      email: 'admin@example.com',
      password: 'S3cret!pass',
    });
    expect(pocketbaseConnectionInput(form({ mode: 'token', token: ' pbtok.a.b ' }))).toEqual({ url: 'https://pb.example.com', token: 'pbtok.a.b' });
    expect(pocketbaseConnectionInput(form({ trustCertificate: true, caCertificate: ' PEM ' }))).toMatchObject({ trustCertificate: true, caCertificate: 'PEM' });
    expect(pocketbaseImportBody(form(), { teamId: 't', name: 'app', tables: ['public.posts'], schemaChoice: { foreignKeys: false } })).toMatchObject({
      teamId: 't', name: 'app', tables: ['public.posts'], includeIndexes: true, includeForeignKeys: false, email: 'admin@example.com',
    });
  });

  it('shows email@host/path and never the password or the token', () => {
    expect(pocketbaseConnectionDisplay(form())).toBe('admin@example.com@pb.example.com');
    expect(pocketbaseConnectionDisplay(form({ url: 'https://pb.example.com:8443/base/' }))).toBe('admin@example.com@pb.example.com:8443/base');
    expect(pocketbaseConnectionDisplay(form({ mode: 'token', token: 'tok-secret' }))).toBe('pb.example.com');
    expect(pocketbaseConnectionDisplay(form({ url: 'nope' }))).toBe('');
    const secrets = pocketbaseConnectionSecrets(form({ token: 'tok-secret' }));
    expect(secrets).toEqual(['S3cret!pass', 'tok-secret']);
    expect(redactSecrets('failed with S3cret!pass and tok-secret', secrets)).not.toMatch(/S3cret|tok-secret/);
  });
});

const RESULT: PocketbaseValidateResult = {
  valid: true, host: 'pb.example.com', database: 'pb', user: 'admin@example.com', version: 'PocketBase 0.23 or newer',
  sizeBytes: 2048, maxSourceBytes: 1024, tooLarge: true, tableCount: 2, estimatedRows: 3,
  tables: [
    { schema: 'public', name: 'posts', rows: 2, indexes: 1, primaryKey: true, uniques: 0, references: ['public.authors'], source: 'posts' },
    { schema: 'public', name: 'authors', rows: 1, indexes: 1, primaryKey: true, uniques: 1, references: [], source: 'authors' },
  ],
  notMigrated: [{ kind: 'view', name: 'post_titles', count: 1, reason: 'View collections are not migrated.' }],
  canWrite: true, writeWarning: 'A superuser can change everything on this server.', warnings: ['Legacy server.'], tls: { verified: false },
};

describe('console lines', () => {
  it('a tested connection: version, TLS, collections, limit, warnings, not migrated', () => {
    const text = pocketbaseValidationLines(RESULT, t).map((l) => l.text).join('\n');
    expect(text).toContain('Connected to admin@example.com@pb.example.com: PocketBase 0.23 or newer');
    expect(text).toContain('not verified');
    expect(text).toContain('2 collections to copy, about 3 records');
    expect(text).toMatch(/above the limit/);
    expect(text).toContain('A superuser can change everything on this server.');
    expect(text).toContain('Legacy server.');
    expect(text).toContain('post_titles');
  });

  it('the plan names PocketBase, the public schema, the mapping and what is not copied', () => {
    const selection = summarizeSelection(RESULT.tables, new Set(['public.posts']), { indexes: true, foreignKeys: true });
    const text = pocketbasePlanLines({ display: 'admin@example.com@pb.example.com', version: RESULT.version, targetName: 'app', selection, tableTotal: 2, cuts: [{ from: 'public.posts', to: 'public.authors' }], trusted: true }, t)
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('Source: PocketBase 0.23 or newer at admin@example.com@pb.example.com (read only)');
    expect(text).toContain('Collections: 1 of 2 selected');
    expect(text).toContain('public schema');
    expect(text).toContain('single relation becomes a foreign key');
    expect(text).toContain('public.authors is not selected');
    expect(text).toContain('uploaded files');
  });
});
