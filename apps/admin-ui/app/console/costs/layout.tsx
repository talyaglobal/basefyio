import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';
import { consoleMetadata } from '@/lib/console-metadata';

// Server-side tab title, so it is right on a hard load (the pages themselves are client components).
export const generateMetadata = consoleMetadata('/console/costs');

export default function Layout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['consoleCostsPage', 'consoleCosts']}>{children}</SegmentMessages>;
}
