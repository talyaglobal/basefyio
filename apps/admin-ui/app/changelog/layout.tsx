import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SegmentMessages } from '@/components/segment-messages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('changelog.meta');
  return { title: t('title'), description: t('description') };
}

export default function ChangelogLayout({ children }: { children: React.ReactNode }) {
  return <SegmentMessages namespaces={['changelog']}>{children}</SegmentMessages>;
}
