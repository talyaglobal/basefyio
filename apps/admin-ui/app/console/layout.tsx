import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ConsoleShell } from '@/components/console/shell';
import { SegmentMessages } from '@/components/segment-messages';
import { consoleMetadata } from '@/lib/console-metadata';

// Server layout: the client shell (session, sidebar) lives in components/console/shell. Routes
// override this with their own layout's metadata; this is the default for Overview and new routes.
export const metadata: Metadata = consoleMetadata('/console');

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <SegmentMessages namespaces={['consoleShell', 'consoleHome']}>
      <ConsoleShell>{children}</ConsoleShell>
    </SegmentMessages>
  );
}
