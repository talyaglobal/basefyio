// apps/<app>/messages/source-only.json lists the namespaces that exist in English only, such as the text of
// llms.txt: ["llms"]. They are never translated. No file means none.

import fs from 'node:fs';
import path from 'node:path';

export const SOURCE_ONLY_FILE = 'source-only.json';

/** The catalog file names ("llms.json") of a messages folder that are not translated. Throws on a bad list. */
export function sourceOnlyFiles(messages) {
  const file = path.join(messages, SOURCE_ONLY_FILE);
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list) || list.some((n) => typeof n !== 'string')) throw new Error('a list of namespace names is expected');
  return list.map((n) => `${n}.json`);
}
