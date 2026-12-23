import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_APPWRITE_FORM,
  appwriteConnectionDisplay,
  appwriteConnectionInput,
  appwriteConnectionProblem,
  appwriteConnectionSecrets,
  appwriteImportBody,
  appwritePlanLines,
  appwriteValidationLines,
  type AppwriteForm,
} from '../appwrite-migration';
import { redactSecrets } from '../migration-console';
import { summarizeSelection } from '../migration-tables';
import type { AppwriteValidateResult } from '../types';
import migrationConsole from '../../messages/en/migrationConsole.json';
import migrationScreen from '../../messages/en/migrationScreen.json';

// The English catalogs: the tests read the sentences people see.
const t = createTranslator({ locale: 'en', messages: { migrationConsole }, namespace: 'migrationConsole' });
const tProblems = createTranslator({ locale: 'en', messages: { migrationScreen }, namespace: 'migrationScreen.problems' });

const KEY = 'standard_0123456789abcdef';
const form = (over: Partial<AppwriteForm> = {}): AppwriteForm => ({ ...EMPTY_APPWRITE_FORM, projectId: 'shop-project', apiKey: KEY, ...over });

describe('the Appwrite form', () => {
  it('starts on Appwrite Cloud with every database', () => {
    expect(EMPTY_APPWRITE_FORM.endpoint).toBe('https://cloud.appwrite.io/v1');
    expect(EMPTY_APPWRITE_FORM.databaseId).toBe('');
    expect(appwriteConnectionProblem(EMPTY_APPWRITE_FORM, tProblems)).toBe('Enter the project ID.');
  });

  it('needs an https endpoint, a project ID and a key', () => {
    expect(appwriteConnectionProblem(form(), tProblems)).toBe('');
    expect(appwriteConnectionProblem(form({ endpoint: '' }), tProblems)).toBe('Enter the Appwrite endpoint.');
    expect(appwriteConnectionProblem(form({ endpoint: 'http://appwrite.example.com/v1' }), tProblems)).toMatch(/https:\/\//);
    expect(appwriteConnectionProblem(form({ endpoint: 'appwrite.example.com' }), tProblems)).toMatch(/https:\/\/host\/v1/);
    expect(appwriteConnectionProblem(form({ endpoint: 'https://k:s@appwrite.example.com/v1' }), tProblems)).toMatch(/login/);
    expect(appwriteConnectionProblem(form({ projectId: '_x' }), tProblems)).toMatch(/project ID/);
    expect(appwriteConnectionProblem(form({ apiKey: ' ' }), tProblems)).toMatch(/API key/);
    expect(appwriteConnectionProblem(form({ databaseId: 'a/b' }), tProblems)).toMatch(/database ID/);
    expect(appwriteConnectionProblem(form({ caCertificate: 'x'.repeat(17 * 1024) }), tProblems)).toMatch(/16 KB/);
  });

  it('sends the database only when given, and the certificate options only when set', () => {
    expect(appwriteConnectionInput(form({ projectId: ' shop-project ' }))).toEqual({ endpoint: 'https://cloud.appwrite.io/v1', projectId: 'shop-project', apiKey: KEY });
    expect(appwriteConnectionInput(form({ databaseId: 'main', trustCertificate: true, caCertificate: ' PEM ' }))).toMatchObject({
      databaseId: 'main', trustCertificate: true, caCertificate: 'PEM',
    });
    expect(appwriteImportBody(form(), { teamId: 't', name: 'app', schemaChoice: {} })).toMatchObject({ teamId: 't', name: 'app', includeIndexes: true, includeForeignKeys: true });
  });

  it('shows project@host/database and never the key', () => {
    expect(appwriteConnectionDisplay(form())).toBe('shop-project@cloud.appwrite.io');
    expect(appwriteConnectionDisplay(form({ endpoint: 'https://aw.example.com:8443/base/v1', databaseId: 'main' }))).toBe('shop-project@aw.example.com:8443/base/main');
    expect(appwriteConnectionDisplay(form({ endpoint: 'nope' }))).toBe('');
    expect(appwriteConnectionSecrets(form())).toEqual([KEY]);
    expect(redactSecrets(`refused ${KEY}`, appwriteConnectionSecrets(form()))).not.toContain(KEY);
  });
});

const RESULT: AppwriteValidateResult = {
  valid: true, host: 'cloud.appwrite.io', database: 'main', user: 'shop-project', version: 'Appwrite 1.6.1',
  sizeBytes: 2048, maxSourceBytes: 1024, tooLarge: true, tableCount: 2, estimatedRows: 34,
  tables: [
    { schema: 'public', name: 'posts', rows: 2, indexes: 1, primaryKey: true, uniques: 0, references: ['public.authors'], source: 'posts' },
    { schema: 'public', name: 'authors', rows: 32, indexes: 2, primaryKey: true, uniques: 1, references: [], source: 'authors' },
  ],
  notMigrated: [{ kind: 'feature', count: 1, reason: 'Users (Auth), teams, storage buckets and files, functions, messaging and sites are not migrated.' }],
  canWrite: true, writeWarning: "basefyio cannot see this API key's scopes.", warnings: [], tls: { verified: true },
};

describe('console lines', () => {
  it('a tested connection: project, version, collections, limit, key warning, not migrated', () => {
    const text = appwriteValidationLines(RESULT, t).map((l) => l.text).join('\n');
    expect(text).toContain('Connected to project shop-project at cloud.appwrite.io: Appwrite 1.6.1');
    expect(text).toContain('server certificate was verified');
    expect(text).toContain('2 collections to copy, about 34 documents');
    expect(text).toMatch(/above the limit/);
    expect(text).toContain("cannot see this API key's scopes");
    expect(text).toContain('storage buckets');
  });

  it('the plan names Appwrite, the public schema, the mapping and what is not copied', () => {
    const selection = summarizeSelection(RESULT.tables, new Set(['public.posts']), { indexes: true, foreignKeys: true });
    const text = appwritePlanLines({ display: 'shop-project@cloud.appwrite.io', version: RESULT.version, targetName: 'app', selection, tableTotal: 2, cuts: [{ from: 'public.posts', to: 'public.authors' }], trusted: false }, t)
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('Source: Appwrite 1.6.1 at shop-project@cloud.appwrite.io (read only)');
    expect(text).toContain('Collections: 1 of 2 selected');
    expect(text).toContain('document $id is its text primary key');
    expect(text).toContain('public.authors is not selected');
    expect(text).toContain('not part of an Appwrite migration');
  });
});
