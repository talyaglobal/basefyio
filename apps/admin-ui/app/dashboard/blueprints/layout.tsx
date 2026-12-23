import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function BlueprintsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['blueprints']}>{children}</SegmentMessages>;
}
