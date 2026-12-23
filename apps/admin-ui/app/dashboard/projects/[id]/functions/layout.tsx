import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function FunctionsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['functions']}>{children}</SegmentMessages>;
}
