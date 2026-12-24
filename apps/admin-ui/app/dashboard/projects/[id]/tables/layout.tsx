import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function TablesLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['tableEditor', 'importData', 'documents', 'rlsPolicies']}>{children}</SegmentMessages>;
}
