import { BadRequestException } from '@nestjs/common';

/**
 * Document keys with a "." or a leading "$" cannot be queried, sorted or indexed: the filter and
 * index paths read "a.b" as nesting and "$" as an operator (#446). Collections created from this
 * release on refuse them on every write. Older collections accepted them for a long time and apps
 * may rely on that, so they keep accepting them: the same "enforced only for what is created from
 * now on" rule the data engine uses for validation rules (#447, RULES_ENFORCED_FROM).
 *
 * A collection is a plain table with no creation time of its own, so the cutoff is a marker
 * written at creation instead of a date: the table comment carries STRICT_KEYS_MARKER.
 */
export const STRICT_KEYS_MARKER = 'basefyio:strict-keys';

/** The statement that marks a freshly created collection table (qualified, already quoted). */
export function markStrictKeysSql(qualifiedTable: string): string {
  return `COMMENT ON TABLE ${qualifiedTable} IS '${STRICT_KEYS_MARKER}'`;
}

/** Whether a table comment carries the marker. */
export function commentEnforcesKeys(comment: string | null | undefined): boolean {
  return typeof comment === 'string' && comment.includes(STRICT_KEYS_MARKER);
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** Reads the marker of nosql.<collection>. A missing table reads as not strict; the write then reports it. */
export async function collectionEnforcesKeys(client: Queryable, schema: string, collection: string): Promise<boolean> {
  const res = await client.query(
    `SELECT obj_description(to_regclass($1), 'pg_class') AS comment`,
    [`"${schema}"."${collection}"`],
  );
  return commentEnforcesKeys(res.rows[0]?.comment);
}

/** The path of the first key that is not allowed, or null. Looks inside nested objects and arrays. */
export function findUnsafeKey(value: unknown, path = ''): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafeKey(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const here = path ? `${path}.${key}` : key;
    if (key.includes('.') || key.startsWith('$')) return here;
    const hit = findUnsafeKey(v, here);
    if (hit) return hit;
  }
  return null;
}

/** 400 naming the first key that contains "." or starts with "$". */
export function assertSafeKeys(docs: unknown[]): void {
  for (const doc of docs) {
    const key = findUnsafeKey(doc);
    if (key !== null) {
      throw new BadRequestException({
        message:
          `Document key "${key}" is not allowed: keys may not contain "." or start with "$", ` +
          'because filters, sorting and indexes could not reach the field. Rename the key, or nest the value.',
        code: 'invalid_document_key',
      });
    }
  }
}
