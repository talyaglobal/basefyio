import { SegmentMessages } from '@/components/segment-messages';

export default function CliAuthorizeLayout({ children }: { children: React.ReactNode }) {
  return <SegmentMessages namespaces={['auth']}>{children}</SegmentMessages>;
}
