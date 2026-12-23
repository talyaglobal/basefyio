'use client';

import { useEffect } from 'react';
import { setPlanLimitText } from '@/lib/api';

export function PlanLimitText({ fallback, upgrade }: { fallback: string; upgrade: string }) {
  useEffect(() => setPlanLimitText({ fallback, upgrade }), [fallback, upgrade]);
  return null;
}
