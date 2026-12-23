import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function TablesLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['importData', 'documents', 'rlsPolicies']}>{children}</SegmentMessages>;
}
