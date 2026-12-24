import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ApiExplorerLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['apiExplorer']}>{children}</SegmentMessages>;
}
