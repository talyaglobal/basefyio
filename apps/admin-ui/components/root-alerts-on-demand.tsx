'use client';

import { onDemand } from '@/components/on-demand';

// The ROOT alerts sit on pages every customer opens (the header, the overview) and are shown to operators
// only. Their code and their texts come when an operator's page draws them, so a customer downloads neither.
// The panel of the administration page takes this way too: nothing imports the components directly.

/** The badge draws nothing before its first answer either. */
const Nothing = () => null;

/** Holds the least height of the panel, so the page below moves as little as before. */
const PanelSpace = () => <div className="min-h-[120px]" />;

export const RootAlertsIndicator = onDemand({
  load: () => import('@/components/root-alerts-indicator').then((m) => m.RootAlertsIndicator),
  messages: { consoleAlerts: (locale) => import(`../messages/${locale}/consoleAlerts.json`) },
  loading: Nothing,
});

export const RootAlertsPanel = onDemand({
  load: () => import('@/components/root-alerts-panel').then((m) => m.RootAlertsPanel),
  messages: { consoleAlerts: (locale) => import(`../messages/${locale}/consoleAlerts.json`) },
  loading: PanelSpace,
});
