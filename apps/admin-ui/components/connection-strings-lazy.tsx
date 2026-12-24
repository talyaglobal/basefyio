'use client';

import { onDemand } from '@/components/on-demand';
import { ContentLoader } from '@/components/ui/content-loader';

/**
 * The connection details, for the Connect page and the Connect dialog of the header. It brings the schema
 * validator (90 KB) and its texts with it, so both come when it is first shown.
 */
export const ConnectionStringsView = onDemand<{ projectId: string }>({
  load: () => import('@/components/connection-strings').then((m) => m.ConnectionStringsView),
  messages: { connectPage: (locale) => import(`../messages/${locale}/connectPage.json`) },
  loading: ContentLoader,
});
