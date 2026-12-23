import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function StorageLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['storage']}>{children}</SegmentMessages>;
}
