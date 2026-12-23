/** Renaming one stored file inside its own folder (feedback #89). */
export type RenameCheck =
  | { ok: true; destination: string }
  | {
      ok: false;
      error: string;
      /** A message of `storage.renameRefusal`; `error` is its English. */
      key: 'empty' | 'slash' | 'dots' | 'characters' | 'tooLong' | 'same' | 'taken';
      values?: Record<string, string>;
    };

/**
 * `source` is the whole key (folder prefix + name). `newName` is what the user typed: a name only,
 * never a path, so a rename cannot move the file. `existingKeys` are the keys already in the bucket.
 */
export function checkRename(source: string, newName: string, existingKeys: Iterable<string>): RenameCheck {
  const name = newName.trim();
  const slash = source.lastIndexOf('/');
  const folder = slash >= 0 ? source.slice(0, slash + 1) : '';
  const oldName = source.slice(folder.length);
  if (!name) return { ok: false, error: 'Enter a file name.', key: 'empty' };
  if (name.includes('/')) return { ok: false, error: 'A name cannot contain "/". Use Move to change the folder.', key: 'slash' };
  if (name === '.' || name === '..') return { ok: false, error: 'This is not a valid file name.', key: 'dots' };
  if (/[?#<>:*|\\\u0000-\u001f\u007f]/.test(name)) {
    return {
      ok: false,
      error: 'A name cannot contain any of ? # < > : * | \\ or control characters.',
      key: 'characters',
      values: { characters: '? # < > : * | \\' },
    };
  }
  if (name.length > 255) return { ok: false, error: 'The name is too long (255 characters at most).', key: 'tooLong' };
  if (name === oldName) return { ok: false, error: 'This is already the name of the file.', key: 'same' };
  const destination = folder + name;
  for (const key of existingKeys) {
    if (key === destination) return { ok: false, error: `A file named "${name}" already exists in this folder.`, key: 'taken', values: { name } };
  }
  return { ok: true, destination };
}
