import { existsSync, readdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';

/**
 * The e-mail catalogs, `messages/<locale>/<namespace>.json`. `nest build` copies them to
 * `dist/messages`, so the nearest `messages` folder above this file is the right one in both places.
 */
type Catalog = { [key: string]: string | Catalog };

function findMessagesDir(): string {
  for (let dir = __dirname; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'messages', 'en', 'common.json'))) return join(dir, 'messages');
    if (dirname(dir) === dir) throw new Error(`The e-mail catalogs (messages/en) are missing: none found above ${__dirname}`);
  }
}

export const MESSAGES_DIR = findMessagesDir();

function load(locale: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(MESSAGES_DIR, locale);
  if (!existsSync(dir)) return out;
  const walk = (node: Catalog, path: string) => {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') out.set(`${path}.${k}`, v);
      else if (v && typeof v === 'object') walk(v, `${path}.${k}`);
    }
  };
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    try {
      walk(JSON.parse(readFileSync(join(dir, file), 'utf8')), file.slice(0, -'.json'.length));
    } catch (err) {
      // A broken translation file must not stop a mail: its messages fall back to English.
      if (locale === 'en') throw err;
    }
  }
  return out;
}

// English is read when the API starts: a build without it fails there, not on the first password reset.
const catalogs = new Map<string, Map<string, string>>([['en', load('en')]]);

/** `key` is `<namespace>.<path>`. Undefined when this language does not have the message. */
export function catalogMessage(locale: string, key: string): string | undefined {
  let catalog = catalogs.get(locale);
  if (!catalog) catalogs.set(locale, (catalog = load(locale)));
  return catalog.get(key) || undefined;
}

export const englishKeys = (): string[] => [...catalogs.get('en')!.keys()];

/** Tests only: replaces the messages of a language (null: read from disk again). */
export function setCatalogForTest(locale: string, messages: Record<string, string> | null): void {
  if (messages) catalogs.set(locale, new Map(Object.entries(messages)));
  else catalogs.delete(locale);
}
