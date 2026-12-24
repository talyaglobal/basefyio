import { createElement as h, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { installTinyDom, mount, TinyElement } from './support/tiny-dom';
import apiTokens from '../../messages/en/apiTokens.json';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';

installTinyDom();
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: ReactNode }) => h('a', props, children) }));
vi.mock('@/lib/use-live-refresh', () => ({ useLiveArea: () => {} }));
vi.mock('@/components/ui/dialog', () => {
  const none = () => null;
  return { Dialog: none, DialogContent: none, DialogDescription: none, DialogFooter: none, DialogHeader: none, DialogTitle: none };
});
vi.mock('@/lib/api', () => ({
  api: { apiTokens: { list: async () => [{ id: 'k1', name: 'deploy', tokenPrefix: 'bfp_a1', scopes: ['projects:read'], status: 'active', createdAt: '2026-12-01T10:00:00Z' }] } },
}));

/**
 * A visually hidden label is absolutely positioned. Inside a sideways scroller that is not itself positioned it is laid
 * out against the page, so the page grows to the width of the table and the dialogs open off screen on a phone.
 */
it('keeps the hidden labels of the table inside its own scroller', async () => {
  const { ApiTokens } = await import('@/components/api-tokens');
  const page = await mount(h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: { apiTokens, common, errors } as never, children: h(ApiTokens) }));
  const hidden = page.container.all('table')[0].all().filter((e) => e.getAttribute('class')?.split(' ').includes('sr-only'));
  expect(hidden.length).toBeGreaterThan(0);
  for (const label of hidden) {
    let box = label.parentNode as TinyElement;
    while (!/\b(relative|sticky)\b|overflow-x-auto/.test(box.getAttribute('class') ?? '')) box = box.parentNode as TinyElement;
    expect(box.getAttribute('class')).toMatch(/\b(relative|sticky)\b/);
  }
  await page.unmount();
});
