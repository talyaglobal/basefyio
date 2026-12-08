import { describe, expect, it } from 'vitest';
import {
  buildSqlAssistPrompt,
  collapseHistory,
  isCancelledRunError,
  isUnknownRunIdError,
  newRunId,
  queryPreview,
  type SqlHistoryEntry,
} from '../sql-workbench';

const entry = (id: string, query: string): SqlHistoryEntry => ({
  id,
  query,
  rowCount: 1,
  duration: 3,
  error: null,
  createdAt: '2026-12-08T10:00:00Z',
});

describe('collapseHistory', () => {
  it('folds the same query run back to back into the newest one', () => {
    const out = collapseHistory([entry('3', 'select 1'), entry('2', 'select 1 '), entry('1', 'select 2')]);
    expect(out.map((e) => e.id)).toEqual(['3', '1']);
  });

  it('keeps a query that comes back after another', () => {
    const out = collapseHistory([entry('3', 'a'), entry('2', 'b'), entry('1', 'a')]);
    expect(out.map((e) => e.id)).toEqual(['3', '2', '1']);
  });
});

describe('queryPreview', () => {
  it('folds whitespace and shortens long queries', () => {
    expect(queryPreview('select\n  1')).toBe('select 1');
    expect(queryPreview('x'.repeat(200), 10)).toHaveLength(10);
  });
});

describe('newRunId', () => {
  it('makes a UUID the API accepts', () => {
    expect(newRunId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(newRunId()).not.toBe(newRunId());
  });
});

describe('run errors', () => {
  it('knows a cancelled run', () => {
    expect(isCancelledRunError({ message: 'Query cancelled.', details: { cancelled: true } })).toBe(true);
    expect(isCancelledRunError({ message: 'SQL error: x', details: { line: 1 } })).toBe(false);
    expect(isCancelledRunError(null)).toBe(false);
  });

  it('knows an older API refusing the runId field, and nothing else', () => {
    expect(isUnknownRunIdError({ status: 400, message: 'property runId should not exist' })).toBe(true);
    expect(isUnknownRunIdError({ status: 400, message: 'SQL error: syntax error' })).toBe(false);
    expect(isUnknownRunIdError({ status: 500, message: 'property runId should not exist' })).toBe(false);
  });
});

describe('buildSqlAssistPrompt', () => {
  it('asks for a fix when the query failed', () => {
    const p = buildSqlAssistPrompt('select * from nope', 'relation "nope" does not exist');
    expect(p).toContain('select * from nope');
    expect(p).toContain('relation "nope" does not exist');
    expect(p).toMatch(/corrected PostgreSQL/);
  });

  it('asks for an explanation otherwise', () => {
    const p = buildSqlAssistPrompt('select 1', null);
    expect(p).toMatch(/Explain what this query does/);
    expect(p).not.toContain('--- Error ---');
  });
});
