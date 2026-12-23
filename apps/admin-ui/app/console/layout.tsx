import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ConsoleShell } from '@/components/console/shell';
import { consoleMetadata } from '@/lib/console-metadata';

// Server layout: the client shell (session, sidebar) lives in components/console/shell. Routes
// override this with their own layout's metadata; this is the default for Overview and new routes.
export const metadata: Metadata = consoleMetadata('/console');

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return <ConsoleShell>{children}</ConsoleShell>;
}
