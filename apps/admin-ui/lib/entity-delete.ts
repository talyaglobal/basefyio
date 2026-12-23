/**
 * Finishing an entity delete in the dashboard (#175). A document delete is a soft delete, and an
 * entity cannot be deleted while any document is stored, so the confirmed delete removes the
 * already deleted ones for good first. A live document is never purged.
 */
import type { DataEngineDoc, DataEnginePage } from './types';

/** The most ids one bulk delete takes. */
const BATCH = 500;

/** `key` is a message of `documents.entity`; null when the sentence is the server's own. */
export class EntityDeleteError extends Error {
  constructor(message: string, readonly key: 'liveAgain' | 'purgeFailed' | null) {
    super(message);
  }
}

export interface EntityDocumentsApi {
  list(opts: { includeSoftDeleted?: boolean; limit: number }): Promise<DataEnginePage>;
  purge(ids: string[]): Promise<{ deleted: number; error?: string }>;
}

/** Live and soft-deleted documents of the whole entity, whatever filter the screen has on. */
export async function storedDocumentCounts(api: EntityDocumentsApi) {
  const live = (await api.list({ limit: 1 })).total;
  const all = (await api.list({ includeSoftDeleted: true, limit: 1 })).total;
  return { live, deleted: Math.max(0, all - live) };
}

/** Permanently removes the soft-deleted documents; stops before purging anything once a live one shows up. */
export async function purgeDeletedDocuments(api: EntityDocumentsApi): Promise<void> {
  for (;;) {
    const { data } = await api.list({ includeSoftDeleted: true, limit: BATCH });
    if (data.length === 0) return;
    if (data.some((d: DataEngineDoc) => !d._deletedAt)) {
      throw new EntityDeleteError('This entity has documents that are not deleted. Nothing more was removed.', 'liveAgain');
    }
    const result = await api.purge(data.map((d) => d._id));
    if (result.error || result.deleted === 0) {
      throw new EntityDeleteError(result.error ?? 'The deleted documents could not be removed.', result.error ? null : 'purgeFailed');
    }
  }
}
