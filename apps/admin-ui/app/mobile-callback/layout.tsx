import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SegmentMessages } from '@/components/segment-messages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.mobileCallback.meta');
  return { title: t('title'), description: t('description'), robots: { index: false, follow: false } };
}

export default function MobileCallbackLayout({ children }: { children: React.ReactNode }) {
  return <SegmentMessages namespaces={['auth']}>{children}</SegmentMessages>;
}
