'use client';

/**
 * Live-refresh for project pages: every mutation already broadcasts a
 * project-channel activity event — this hook listens and re-runs the
 * caller's loader so any open tab reflects changes without a refresh.
 *
 * Kinds use prefix matching against the activity kind taxonomy
 * ('table.', 'storage.', 'auth.', 'collection.', 'project_export.', …);
 * pass [''] to react to every project event.
 */

import { useEffect, useRef } from 'react';
import { subscribebasefyioRealtime } from '@/lib/basefyio-realtime';
import { catchUpOnReconnect } from '@/lib/realtime-catch-up';

export function useLiveProjectRefresh(
  projectId: string | undefined,
  kindPrefixes: string[],
  refresh: () => void | Promise<void>,
  debounceMs = 300,
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const prefixesKey = kindPrefixes.join('|');

  useEffect(() => {
    if (!projectId) return;
    const prefixes = prefixesKey.split('|').filter((p) => p !== undefined);
    let timer: ReturnType<typeof setTimeout> | null = null;

    const catchUp = catchUpOnReconnect(() => refreshRef.current());
    const unsubscribe = subscribebasefyioRealtime(`project:${projectId}`, (event) => {
      const kind = (event.payload as { kind?: string } | undefined)?.kind ?? '';
      if (!prefixes.some((p) => kind.startsWith(p))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void refreshRef.current();
      }, debounceMs);
    }, catchUp.reconnected);

    return () => {
      if (timer) clearTimeout(timer);
      catchUp.cancel();
      unsubscribe?.();
    };
  }, [projectId, prefixesKey, debounceMs]);
}

/**
 * Refresh one component when a write touched its area (any tab, user, replica or API client).
 * `scope` picks the channel: a project, a team or the signed-in user. `areas` are the first
 * path segment after the id on the server ("branches", "flows", "functions", "account", ...).
 */
export function useLiveArea(
  scope: { project?: string; team?: string; user?: string },
  areas: string[],
  refresh: () => void | Promise<void>,
  debounceMs = 400,
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const channel = scope.project ? `project:${scope.project}` : scope.team ? `team:${scope.team}` : scope.user ? `user:${scope.user}` : '';
  const areasKey = areas.join('|');

  useEffect(() => {
    if (!channel) return;
    const wanted = areasKey.split('|');
    let timer: ReturnType<typeof setTimeout> | null = null;
    const catchUp = catchUpOnReconnect(() => refreshRef.current());
    const unsubscribe = subscribebasefyioRealtime(channel, (event) => {
      if (event.entityType !== 'project_change' && event.entityType !== 'team_change' && event.entityType !== 'user_change') return;
      const area = (event.payload as { area?: string } | undefined)?.area ?? '';
      if (!wanted.includes(area)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void refreshRef.current(); }, debounceMs);
    }, catchUp.reconnected);
    return () => {
      if (timer) clearTimeout(timer);
      catchUp.cancel();
      unsubscribe?.();
    };
  }, [channel, areasKey, debounceMs]);
}
