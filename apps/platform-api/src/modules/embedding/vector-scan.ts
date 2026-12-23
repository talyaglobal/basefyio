/**
 * How far an HNSW index scan looks. pgvector's defaults stop after 40 candidates and apply every other condition
 * afterwards: a search for 100 rows got 40 at most, and a search inside a namespace or project whose rows were not
 * among those 40 got too few rows, or none, although they exist. `strict_order` (pgvector 0.8 and later) goes on
 * through the index, nearest first, until the limit is met or `hnsw.max_scan_tuples` rows were visited.
 *
 * Older versions keep the plain scan. Both settings are transaction-local: run this inside the transaction of the search. A distance threshold does not
 * belong in the WHERE clause of the scanned query, or the scan goes on although only farther rows are left.
 */
export const VECTOR_SCAN_SQL = `SELECT set_config('hnsw.ef_search', $1, true),
  CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector' AND string_to_array(extversion, '.')::int[] >= '{0,8}')
       THEN set_config('hnsw.iterative_scan', 'strict_order', true) END`;

/** Candidates per step of the scan: at least 100 (better recall than the default 40), at most pgvector's 1000. */
export function vectorScanCandidates(limit: number): string {
  return String(Math.min(Math.max(limit, 100), 1000));
}
