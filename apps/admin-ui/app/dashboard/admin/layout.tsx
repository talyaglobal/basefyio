import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <SegmentMessages
      namespaces={[
        'organizations',
        'consoleQuickbooks',
        'consolePricing',
        'consoleDecks',
        'consoleAdmin',
        'consoleAdminAudit',
        'consoleAdminOrganizations',
        'consoleAdminPermissions',
        'consoleAdminPlans',
        'consoleAdminReports',
        'consoleAdminStripe',
        'consoleAdminTraffic',
        'consoleAdminUsers',
        'trash',
        'consoleShell',
      ]}
    >
      {children}
    </SegmentMessages>
  );
}
