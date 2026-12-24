import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function AccountLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['account', 'mcp']}>{children}</SegmentMessages>;
}
