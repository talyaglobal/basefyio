import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function EmbeddingsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['embeddings']}>{children}</SegmentMessages>;
}
