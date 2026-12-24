'use client';

import { useTranslations } from 'next-intl';
import { InfraCostsTab } from '@/components/infra-costs-tab';
import { PageHeader } from '@/components/console/ui';

export default function ConsoleCostsPage() {
  const t = useTranslations('consoleCostsPage');
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
      />
      <InfraCostsTab hideHeading />
    </>
  );
}
