import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ApiTokensLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['apiTokens']}>{children}</SegmentMessages>;
}
