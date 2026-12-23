import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { UsageMeter } from '@/components/usage-meter';
import { enforcementKey, type EnforcedMetric } from '@/lib/plan-resources';
import usage from '../../messages/en/usage.json';
import usageMeter from '../../messages/en/usageMeter.json';

const GB = 1024 ** 3;
const meter = (props: Omit<Parameters<typeof UsageMeter>[0], 'label'>) =>
  renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: { usageMeter } as never, children: h(UsageMeter, { label: 'Storage', upgradeHref: '/plans', ...props }) }));
const words = (markup: string) => markup.replace(/<[^>]*>/g, '');

describe('a usage meter', () => {
  it('says how much is used, and nothing more while there is room', () => {
    expect(words(meter({ current: 1234, max: 50_000 }))).toBe('Storage1,234 / 50,000');
    expect(words(meter({ current: 5 * GB, max: 30 * GB, format: 'bytes' }))).toBe('Storage5.0 GB / 30.0 GB');
    expect(words(meter({ current: 3, max: null }))).toBe('Storage3 / Unlimited');
  });

  it('links to the plans near the limit and at it', () => {
    const link = '<a class="font-medium underline underline-offset-2" href="/plans">Upgrade</a>';
    expect(meter({ current: 859, max: 1000 })).toContain(`85% of the limit used. ${link} before you reach it.`);
    expect(meter({ current: 1200, max: 1000 })).toContain(`Limit reached. ${link} to raise it.`);
  });
});

describe('what a limit does today', () => {
  const t = createTranslator({ locale: 'en', messages: { usage }, namespace: 'usage' });
  const metrics: EnforcedMetric[] = ['api_requests', 'egress', 'mau', 'db_size'];

  it('refuses only when it is enforced', () => {
    for (const metric of metrics) {
      expect(t(enforcementKey(metric, 'enforce'))).toMatch(/: enforced\. Owners are mailed at 80% and 100%; past the limit plus a 10% grace, .* refused \(HTTP 4\d\d\)/);
      for (const mode of ['off', 'warn'] as const) expect(t(enforcementKey(metric, mode))).toMatch(/: counted and shown against the limit; not refused at present\.$/);
    }
  });
});
