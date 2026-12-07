/**
 * How to send vectors to an entity in client mode (#361). A vector is not a field of the
 * document: `{ "_vector": [...] }` in an insert is stored as a plain field and is never searched.
 * It goes to its own route, one record at a time or up to 100 per call, with the service key.
 */
export interface ClientVectorSnippets {
  sdk: string;
  curl: string;
}

export function clientVectorSnippets(opts: { apiUrl: string; projectId: string; entity: string; dimensions: number }): ClientVectorSnippets {
  const api = opts.apiUrl.replace(/\/+$/, '');
  const base = `${api}/api/v1/projects/${opts.projectId}/data/${encodeURIComponent(opts.entity)}`;
  const n = Number.isInteger(opts.dimensions) && opts.dimensions > 0 ? opts.dimensions : 3;
  const example = n <= 4 ? Array.from({ length: n }, (_, i) => (i === 0 ? '1' : '0')).join(', ') : `0.12, -0.03, … (${n} numbers)`;
  const sdk = [
    "// server side, with the service key (never in a browser)",
    `const items = bf.data.collection('${opts.entity}')`,
    `const { data: doc } = await items.insert({ name: 'first' })`,
    `await items.setVector(doc.id, [${example}])`,
    `const { data: hits } = await items.search({ vector: [${example}], limit: 5 })`,
  ].join('\n');
  const curl = [
    `# one record`,
    `curl -X PUT "${base}/<record-id>/vector" \\`,
    `  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\`,
    `  -d '{"vector": [${example}]}'`,
    ``,
    `# up to 100 records`,
    `curl -X POST "${base}/vectors" \\`,
    `  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\`,
    `  -d '{"items": [{"id": "<record-id>", "vector": [${example}]}]}'`,
    ``,
    `# nearest records`,
    `curl -X POST "${base}/search" \\`,
    `  -H "apikey: $SERVICE_KEY" -H "Content-Type: application/json" \\`,
    `  -d '{"vector": [${example}], "limit": 5}'`,
  ].join('\n');
  return { sdk, curl };
}
