import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function FeedbacksLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['feedbackComposer', 'feedbacks']}>{children}</SegmentMessages>;
}
