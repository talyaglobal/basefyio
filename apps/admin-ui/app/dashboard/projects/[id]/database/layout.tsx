import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function DatabaseLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['database', 'rlsPolicies']}>{children}</SegmentMessages>;
}
