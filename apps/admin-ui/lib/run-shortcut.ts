'use client';

import { useEffect, useState } from 'react';

/** The label of the run shortcut for this device: "⌘↵" on Apple devices, "Ctrl+Enter" elsewhere (and on the server, so the first render matches). */
export function useRunShortcutLabel(): string {
  const [label, setLabel] = useState('Ctrl+Enter');
  useEffect(() => {
    if (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) setLabel('⌘↵');
  }, []);
  return label;
}
