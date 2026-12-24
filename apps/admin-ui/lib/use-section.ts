'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * One part of a page that loads on its own: it shows a placeholder, its figures, or one line that they did not
 * load, whatever the other parts do. `denied`: the reader's role does not include it, and the part is left out.
 */
export type Section<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T; refreshing: boolean }
  | { status: 'denied' }
  | { status: 'failed' };

/** While a new answer is on its way: the figures of the same subject stay, those of another one go. */
export function startSection<T>(previous: Section<T>, sameSubject: boolean): Section<T> {
  if (sameSubject && previous.status === 'ready') return { ...previous, refreshing: true };
  return sameSubject && previous.status === 'denied' ? previous : { status: 'loading' };
}

export function failSection<T>(error: unknown): Section<T> {
  return { status: (error as { status?: number } | null)?.status === 403 ? 'denied' : 'failed' };
}

/**
 * Loads a section again whenever `key` changes; only the last answer counts. `subject` names whose figures they are:
 * a change of the range within one subject keeps the old figures on screen until the new ones are here.
 * A null `key` waits.
 */
export function useSection<T>(key: string | null, subject: string, load: () => Promise<T>): Section<T> & { reload: () => void } {
  const [section, setSection] = useState<Section<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const shown = useRef<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    const same = shown.current === subject;
    shown.current = subject;
    setSection((previous) => startSection(previous, same));
    loadRef.current().then(
      (data) => { if (!cancelled) setSection({ status: 'ready', data, refreshing: false }); },
      (error) => { if (!cancelled) setSection(failSection(error)); },
    );
    return () => { cancelled = true; };
  }, [key, subject, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...section, reload };
}
