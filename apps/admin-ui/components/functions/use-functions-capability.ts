'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { isCapabilityAvailable } from '@/lib/functions';

export type CapabilityState = 'loading' | 'available' | 'unavailable';

/** Whether Functions is open for a project. A failed answer reads as unavailable, never as an error. */
export function useFunctionsCapability(projectId: string | undefined): CapabilityState {
  const [state, setState] = useState<CapabilityState>('loading');
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setState('loading');
    api.functions
      .capability(projectId)
      .then((cap) => {
        if (!cancelled) setState(isCapabilityAvailable(cap) ? 'available' : 'unavailable');
      })
      .catch(() => {
        if (!cancelled) setState('unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  return state;
}
