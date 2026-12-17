import type { ReactNode } from 'react';
import { consoleMetadata } from '@/lib/console-metadata';

// Server-side tab title, so it is right on a hard load (the pages themselves are client components).
export const metadata = consoleMetadata('/console/investor-presentation');

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
