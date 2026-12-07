'use client';

import { useEffect, useState } from 'react';
import { isVersionSkewError } from './version-skew';
import { hardReload, recoverFromSkew } from './version-skew-client';

/**
 * For error boundaries: when the error comes from version skew (a chunk of another
 * release), reload once before "Something went wrong" is ever shown.
 * - reloading: true while that reload is under way; render a quiet "Updating…" instead.
 * - retry: what the boundary's Retry button should do. For a skew error re-rendering
 *   cannot help, so it reloads the page (current URL kept); otherwise it is reset().
 */
export function useSkewRecovery(error: unknown, reset: () => void): { reloading: boolean; retry: () => void } {
  const skew = isVersionSkewError(error);
  const [reloading, setReloading] = useState(skew);
  useEffect(() => {
    setReloading(recoverFromSkew(error) === 'reload');
  }, [error]);
  return { reloading, retry: skew ? hardReload : reset };
}
