'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import { useLocale } from 'next-intl';
import { onDemand } from '@/components/on-demand';
import type { CreateProjectDialog as Dialog } from '@/components/create-project-dialog';
import { useImportProgress } from '@/lib/import-progress-context';

/** The dialog's props travel as one, so that `open` does not decide when it is downloaded: this file does. */
type Mounted = { dialog: ComponentProps<typeof Dialog> };

const LoadedDialog = onDemand<Mounted>({
  load: () => import('@/components/create-project-dialog').then(({ CreateProjectDialog }) => function MountedDialog({ dialog }: Mounted) {
    return <CreateProjectDialog {...dialog} />;
  }),
  messages: {
    dataAccess: (locale) => import(`../messages/${locale}/dataAccess.json`),
    createProject: (locale) => import(`../messages/${locale}/createProject.json`),
    migration: (locale) => import(`../messages/${locale}/migration.json`),
    migrationConsole: (locale) => import(`../messages/${locale}/migrationConsole.json`),
    migrationScreen: (locale) => import(`../messages/${locale}/migrationScreen.json`),
    importReport: (locale) => import(`../messages/${locale}/importReport.json`),
    databaseAdvisor: (locale) => import(`../messages/${locale}/databaseAdvisor.json`),
  },
  // Nothing stands in while it loads: the dialog appears when it is there.
  loading: () => null,
});

/**
 * The New Project dialog with every import source is one of the largest parts of the dashboard and
 * is seldom opened, so pages mount it on first use. A running import mounts it as well: the progress
 * notice reopens the dialog through it. Once mounted it stays, and keeps its state while closed.
 */
export function CreateProjectDialog(props: ComponentProps<typeof Dialog>) {
  const { activeImport } = useImportProgress();
  const locale = useLocale();
  const [used, setUsed] = useState(false);
  const needed = props.open || !!activeImport;
  useEffect(() => {
    if (needed) setUsed(true);
  }, [needed]);

  // Fetched in a quiet moment after the page has loaded, so the first click does not wait for it.
  useEffect(() => {
    const timer = setTimeout(() => LoadedDialog.preload(locale), 5_000);
    return () => clearTimeout(timer);
  }, [locale]);

  return needed || used ? <LoadedDialog dialog={props} /> : null;
}
