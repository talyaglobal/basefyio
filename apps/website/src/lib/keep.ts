/**
 * Keeps the results of a pure, costly function by key, at most `max` of them (the oldest goes first). Pages are rendered
 * per request while their text and code samples only change with a release. A result is shared by all requests, so
 * nobody may change it; a failed call is not kept.
 */
export function keep<T>(max: number, make: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const kept = new Map<string, Promise<T>>();
  return (key) => {
    let result = kept.get(key);
    if (!result) {
      result = make(key);
      kept.set(key, result);
      if (kept.size > max) kept.delete(kept.keys().next().value as string);
      result.catch(() => kept.delete(key));
    }
    return result;
  };
}
