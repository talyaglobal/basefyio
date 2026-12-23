/** The part of a translator a list needs; the path is only known at run time, so it cannot be typed. */
type ListReader = { raw: (path: never) => unknown; has: (path: never) => boolean };

/**
 * A list of texts whose length belongs to the catalog. It is written as an object with the keys "1", "2", …
 * (messages are strings and groups, never arrays), and read in that order:
 *
 *   messageList(t, `pages.${id}.tips`).map(({ key, text }) => <li key={key}>{text}</li>)
 *
 * `t` is a useTranslations() of the namespace. The entries are messages like any other. `values`
 * are the arguments of all of them; code with braces ({{input.id}}) is passed this way, a message cannot hold it. lib/__tests__/i18n-message-list.test.ts
 */
export function messageList(t: ListReader, path: string, values?: Record<string, string | number>): { key: string; text: string }[] {
  // A group a page may leave out ("no tips here") is an empty list, not a missing message.
  const group = t.has(path as never) ? t.raw(path as never) : null;
  if (!group || typeof group !== 'object') return [];
  const text = t as unknown as (path: string, values?: Record<string, string | number>) => string;
  return Object.keys(group).map((key) => ({ key, text: text(`${path}.${key}`, values) }));
}
