'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState, type ComponentProps } from 'react';
import type { CreateProjectDialog as Dialog } from '@/components/create-project-dialog';
import { useImportProgress } from '@/lib/import-progress-context';

const load = () => import('@/components/create-project-dialog').then((m) => m.CreateProjectDialog);
const LoadedDialog = dynamic(load, { ssr: false });

/**
 * The New Project dialog with every import source is one of the largest parts of the dashboard and
 * is seldom opened, so pages mount it on first use. A running import mounts it as well: the progress
 * notice reopens the dialog through it. Once mounted it stays, and keeps its state while closed.
 */
export function CreateProjectDialog(props: ComponentProps<typeof Dialog>) {
  const { activeImport } = useImportProgress();
  const [used, setUsed] = useState(false);
  const needed = props.open || !!activeImport;
  useEffect(() => {
    if (needed) setUsed(true);
  }, [needed]);

  // Fetched in a quiet moment after the page has loaded, so the first click does not wait for it.
  useEffect(() => {
    const timer = setTimeout(() => void load().catch(() => {}), 5_000);
    return () => clearTimeout(timer);
  }, []);

  return needed || used ? <LoadedDialog {...props} /> : null;
}
