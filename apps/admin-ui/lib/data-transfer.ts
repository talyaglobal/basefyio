/** Export and import of documents (entities and collections) as JSON files in the browser (#175). */

/** Most documents one export or import handles; larger sets go through the API. */
export const MAX_TRANSFER_DOCUMENTS = 50_000;
export const EXPORT_PAGE_SIZE = 1000;
const IMPORT_CHUNK_DOCUMENTS = 200;
const IMPORT_CHUNK_BYTES = 1024 * 1024;

type Doc = Record<string, unknown>;

/** Fields the Data Engine sets itself; an imported record gets new ones. */
const ENVELOPE_KEYS = new Set([
  '_id', '_entity', '_projectId', '_schemaVersion', '_version', '_lastEventId', '_eventSequence',
  '_status', '_createdAt', '_updatedAt', '_createdBy', '_deletedAt',
]);

export function withoutEnvelope(doc: Doc): Doc {
  return Object.fromEntries(Object.entries(doc).filter(([k]) => !ENVELOPE_KEYS.has(k)));
}

/** Reads every page. `fetchPage` returns the documents from `offset` on and how many there are in all. */
export async function collectAll(
  fetchPage: (offset: number, limit: number) => Promise<{ rows: Doc[]; total: number }>,
): Promise<Doc[]> {
  const all: Doc[] = [];
  for (;;) {
    const { rows, total } = await fetchPage(all.length, EXPORT_PAGE_SIZE);
    if (total > MAX_TRANSFER_DOCUMENTS) {
      throw new Error(
        `${total} documents are too many to export here (at most ${MAX_TRANSFER_DOCUMENTS}). Add a filter or page through the API.`,
      );
    }
    all.push(...rows);
    if (rows.length === 0 || all.length >= total) return all;
  }
}

/** The documents of an import file: a JSON array, or `{ "documents": [ ... ] }`. */
export function parseImportFile(text: string): Doc[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  const docs = Array.isArray(parsed) ? parsed : (parsed as { documents?: unknown } | null)?.documents;
  if (!Array.isArray(docs) || docs.length === 0) {
    throw new Error('The file must hold a non-empty JSON array of documents.');
  }
  if (docs.length > MAX_TRANSFER_DOCUMENTS) {
    throw new Error(`The file holds more than ${MAX_TRANSFER_DOCUMENTS} documents. Split it first.`);
  }
  const bad = docs.findIndex((d) => !d || typeof d !== 'object' || Array.isArray(d));
  if (bad >= 0) throw new Error(`Document ${bad + 1} is not a JSON object.`);
  return docs as Doc[];
}

/** Request-sized pieces: at most 200 documents or about 1 MB (a larger document goes alone). */
export function chunkDocuments(docs: Doc[]): Doc[][] {
  const chunks: Doc[][] = [];
  let chunk: Doc[] = [];
  let bytes = 0;
  for (const doc of docs) {
    const size = new TextEncoder().encode(JSON.stringify(doc)).length;
    if (chunk.length && (chunk.length >= IMPORT_CHUNK_DOCUMENTS || bytes + size > IMPORT_CHUNK_BYTES)) {
      chunks.push(chunk);
      chunk = [];
      bytes = 0;
    }
    chunk.push(doc);
    bytes += size;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

export interface ChunkResult {
  inserted: number;
  /** Set when the server stopped inside the chunk. */
  error?: string;
}

/**
 * Sends the chunks in order and stops at the first failure. Chunks already written stay written, so
 * the result says how many documents are in.
 */
export async function importChunks(
  docs: Doc[],
  send: (chunk: Doc[]) => Promise<ChunkResult>,
): Promise<{ imported: number; error?: string }> {
  let imported = 0;
  let before = 0;
  for (const chunk of chunkDocuments(docs)) {
    try {
      const res = await send(chunk);
      imported += res.inserted;
      if (res.error) return { imported, error: `Document ${before + res.inserted + 1}: ${res.error}` };
    } catch (err: any) {
      // The bulk route names a bad document by its place in the request; name it by its place in the file.
      const message = String(err?.message ?? err).replace(
        /documents\[(\d+)\]/,
        (_m, i) => `document ${before + Number(i) + 1}`,
      );
      return { imported, error: message };
    }
    before += chunk.length;
  }
  return { imported };
}
