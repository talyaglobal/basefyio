export type Tree = { [key: string]: string | Tree };

/**
 * A translation laid over English: a missing, empty or misshapen entry shows the English text, and a
 * key English does not have is dropped.
 */
export function overEnglish<T extends Tree>(english: T, translated: unknown): T {
  const source = (translated && typeof translated === 'object' ? translated : {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(english).map(([key, text]) => {
      const own = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
      if (typeof text !== 'string') return [key, overEnglish(text, own)];
      return [key, typeof own === 'string' && own.trim() ? own : text];
    }),
  ) as T;
}
