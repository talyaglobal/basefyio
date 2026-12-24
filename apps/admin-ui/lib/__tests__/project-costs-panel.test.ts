import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import common from '../../messages/de/common.json';
import costs from '../../messages/de/costs.json';
import { ProjectCostsPanel } from '@/components/project-costs-panel';
import { setUiLocale } from '@/lib/format';
import type { TeamCostReport } from '@/lib/types';

vi.mock('@/components/ui/form-select', () => ({ FormSelect: () => null }));

const project = (name: string, status: string) => ({
  projectId: name, name, slug: name, status, computeTier: 'Micro', activeHours: 560, amountUsd: 2.04, projectedUsd: 0.001,
  lines: [{ key: 'db_storage', label: 'Database storage', detail: '1.25 GB', amountUsd: 0.5, projectedUsd: 0.7 }],
});
const report = {
  currency: 'usd', generatedAt: '2026-12-20T00:00:00Z',
  period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z', elapsedFraction: 0.6 },
  plan: null, projects: [project('shop', 'ACTIVE'), project('archive', 'DEACTIVATED')], totals: { amountUsd: 4.08, projectedUsd: 5 },
  metered: { apiRequests: 0, bandwidthBytes: 0 }, reconciliation: null, storagePending: false,
  rates: { computeTiers: [], diskUsdPerGbMonth: 0.125, egressUsdPerGb: 0.09, apiRequestsUsdPerMillion: 0 },
} as unknown as TeamCostReport;

afterEach(() => {
  setUiLocale('en');
  vi.unstubAllGlobals();
});

describe('the project costs in German', () => {
  it('names a stopped project in German and writes every amount the German way, on one line', () => {
    vi.stubGlobal('document', { documentElement: { lang: 'de' } });
    setUiLocale('de');
    const html = renderToStaticMarkup(
      h(NextIntlClientProvider, { locale: 'de', timeZone: 'UTC', messages: { costs, common } as never, children: h(ProjectCostsPanel, { report }) }),
    );
    expect(html).toContain('>Deaktiviert<');
    expect(html).toContain('1,25 GB');
    expect(html).toContain('2,04\u00a0$');
    expect(html).toContain('&lt;\u00a00,01\u00a0$');
    expect(html).not.toMatch(/\$\d|\d\.\d\d/);
    const amounts = [...html.matchAll(/<td class="([^"]*)">[^<]*\$<\/td>/g)].map((m) => m[1]);
    expect(amounts.length).toBeGreaterThanOrEqual(8);
    expect(amounts.filter((c) => !c.includes('whitespace-nowrap'))).toEqual([]);
  });
});
