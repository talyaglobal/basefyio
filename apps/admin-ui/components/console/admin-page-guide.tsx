'use client';

import { useTranslations } from 'next-intl';
import { PageGuideView } from '@/components/page-guide';
import { messageList } from '@/lib/i18n/message-list';

/** The guide of the platform administration. On its own, so that its texts are downloaded by operators only. */
export function AdminPageGuide() {
  const t = useTranslations('consoleGuide.admin');
  return (
    <PageGuideView
      asTab
      guide={{ id: 'admin', icon: 'admin' }}
      text={{
        section: t('section'),
        title: t('title'),
        summary: t('summary'),
        items: messageList(t, 'items'),
        tips: messageList(t, 'tips'),
        details: messageList(t, 'details'),
      }}
    />
  );
}
