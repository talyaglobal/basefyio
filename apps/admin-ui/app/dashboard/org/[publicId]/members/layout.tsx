import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function OrganizationMembersLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['team']}>{children}</SegmentMessages>;
}
