export interface BulkDeleteResult {
  deleted: number;
  failed: number;
  /** Why the first refused row was refused: what the request answered. */
  reason: unknown;
}

/** Deletes one by one and goes on after a refusal. A row somebody else already deleted is not a failure. */
export async function deleteEach<T>(items: T[], remove: (item: T) => Promise<unknown>): Promise<BulkDeleteResult> {
  const result: BulkDeleteResult = { deleted: 0, failed: 0, reason: null };
  for (const item of items) {
    try {
      await remove(item);
      result.deleted++;
    } catch (err) {
      const message = String((err as Error)?.message ?? '');
      if (/not found/i.test(message)) continue;
      result.failed++;
      result.reason ??= err;
    }
  }
  return result;
}
