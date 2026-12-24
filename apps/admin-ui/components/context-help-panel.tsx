'use client';

import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { onDemand } from '@/components/on-demand';
import { getHelpForPath } from '@/lib/context-help-data';
import { readPreference, savePreference } from '@/lib/preferences';

const STORAGE_KEY = 'basefyio_context_help_open';

const ContextHelpContent = onDemand({
  load: () => import('@/components/context-help-content').then((m) => m.ContextHelpContent),
  messages: { contextHelp: (locale) => import(`../messages/${locale}/contextHelp.json`) },
  loading: ContextHelpLoading,
});

/** Holds the panel's place, so the page does not move twice. */
function ContextHelpLoading() {
  return <aside aria-busy="true" className="hidden lg:flex w-72 shrink-0 border-l bg-card flex-col" />;
}

function readStored(): boolean {
  if (typeof window === 'undefined') return false;
  return readPreference(STORAGE_KEY) === 'true';
}

export function ContextHelpPanel() {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(readStored);
  const help = getHelpForPath(pathname);

  useEffect(() => {
    savePreference(STORAGE_KEY, String(isOpen));
  }, [isOpen]);

  // Allow external components to open the panel via a custom DOM event.
  useEffect(() => {
    const handler = () => setIsOpen(true);
    window.addEventListener('basefyio-open-help', handler);
    return () => window.removeEventListener('basefyio-open-help', handler);
  }, []);

  if (!help) return null;

  // Toggle button (when closed)
  if (!isOpen) {
    return null;
  }

  return <ContextHelpContent page={help} onClose={() => setIsOpen(false)} />;
}
