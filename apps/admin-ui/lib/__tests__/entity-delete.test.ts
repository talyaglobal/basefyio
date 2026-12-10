import { describe, expect, it, vi } from 'vitest';
import { purgeDeletedDocuments, storedDocumentCounts, type EntityDocumentsApi } from '../entity-delete';

function fake(docs: { _id: string; _deletedAt: string | null }[]) {
  let stored = [...docs];
  const purge = vi.fn(async (ids: string[]) => {
    stored = stored.filter((d) => !ids.includes(d._id));
    return { deleted: ids.length };
  });
  const api: EntityDocumentsApi = {
    list: async ({ includeSoftDeleted, limit }) => {
      const rows = stored.filter((d) => includeSoftDeleted || !d._deletedAt);
      return { data: rows.slice(0, limit) as any, total: rows.length, hasMore: rows.length > limit };
    },
    purge,
  };
  return { api, purge };
}

const gone = (n: number) => Array.from({ length: n }, (_, i) => ({ _id: `d${i}`, _deletedAt: '2026-01-01T00:00:00Z' }));

describe('deleting an entity that still stores deleted documents (#175)', () => {
  it('counts live and deleted documents apart', async () => {
    const { api } = fake([...gone(2), { _id: 'a', _deletedAt: null }]);
    expect(await storedDocumentCounts(api)).toEqual({ live: 1, deleted: 2 });
  });

  it('purges every deleted document, batch by batch', async () => {
    const { api, purge } = fake(gone(501));
    await purgeDeletedDocuments(api);
    expect(purge).toHaveBeenCalledTimes(2);
    expect(await storedDocumentCounts(api)).toEqual({ live: 0, deleted: 0 });
  });

  it('never purges when a live document is there', async () => {
    const { api, purge } = fake([...gone(1), { _id: 'a', _deletedAt: null }]);
    await expect(purgeDeletedDocuments(api)).rejects.toThrow('not deleted');
    expect(purge).not.toHaveBeenCalled();
  });
});
