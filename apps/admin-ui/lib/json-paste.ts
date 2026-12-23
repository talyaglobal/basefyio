/**
 * Pasting into a JSON document editor. A whole document (an object or array) pasted into an empty
 * editor, or over everything in it, is laid out; every other paste is left to the browser, so a
 * value pasted into a field never replaces the document around it. Null means "leave it".
 */
export function pastedDocument(pasted: string, field: { value: string; selectionStart: number; selectionEnd: number }): string | null {
  const rest = (field.value.slice(0, field.selectionStart) + field.value.slice(field.selectionEnd)).trim();
  // An untouched editor holds an empty pair of braces.
  if (rest !== '' && !/^\{\s*\}$/.test(rest)) return null;
  try {
    const parsed: unknown = JSON.parse(pasted);
    return parsed !== null && typeof parsed === 'object' ? JSON.stringify(parsed, null, 2) : null;
  } catch {
    return null;
  }
}
