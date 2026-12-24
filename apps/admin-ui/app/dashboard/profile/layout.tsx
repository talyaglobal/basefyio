import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProfileLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['profile']}>{children}</SegmentMessages>;
}
