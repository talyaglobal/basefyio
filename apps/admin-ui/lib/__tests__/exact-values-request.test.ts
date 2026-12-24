import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';

/** The table and SQL editors ask for unrounded values; an edit would write a rounded one back. */
describe('exact values', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are asked for by the table rows and by the SQL editor', async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return new Response(JSON.stringify({ rows: [], fields: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));
    await api.projects.rows('p1', 'orders');
    await api.sql.execute('p1', 'select 1');
    expect(seen).toHaveLength(2);
    for (const headers of seen) {
      expect(headers['x-basefyio-values']).toBe('exact');
      expect(headers['Content-Type']).toBe('application/json');
    }
  });
});
