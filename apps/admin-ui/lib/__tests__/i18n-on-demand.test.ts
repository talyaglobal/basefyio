import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { onDemand } from '@/components/on-demand';
import { onDemandLoader } from '@/lib/i18n/on-demand-loader';
import english from '../../messages/en/feedbackComposer.json';

const german = { choose: { title: 'Was teilen?' } };
const texts = (byLocale: Partial<Record<AnyLocaleCode, unknown>>) =>
  vi.fn(async (locale: AnyLocaleCode) => {
    if (!(locale in byLocale)) throw new Error(`no chunk for ${locale}`);
    return { default: byLocale[locale] };
  });

describe('onDemandLoader', () => {
  it('loads nothing until it is asked, then once per language', async () => {
    const component = vi.fn(async () => 'Component');
    const feedbackComposer = texts({ en: english, de: german });
    const loader = onDemandLoader(component, { feedbackComposer });
    expect(loader.get('de')).toBeUndefined();
    expect(component).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([loader.load('de'), loader.load('de')]);
    expect(a).toBe(b);
    expect(loader.get('de')).toBe(a);
    await loader.load('de');
    expect(component).toHaveBeenCalledTimes(1);
    expect(feedbackComposer.mock.calls.map(([l]) => l).sort()).toEqual(['de', 'en']);
  });

  it('lays a language over English, so a missing text is English and not a key', async () => {
    const { messages } = await onDemandLoader(async () => 'C', { feedbackComposer: texts({ en: english, de: german }) }).load('de');
    expect(messages.feedbackComposer?.choose.title).toBe('Was teilen?');
    expect(messages.feedbackComposer?.back).toBe('Back');
  });

  it('opens in English when only the language file cannot be loaded', async () => {
    const { messages } = await onDemandLoader(async () => 'C', { feedbackComposer: texts({ en: english }) }).load('ru');
    expect(messages.feedbackComposer).toEqual(english);
  });

  it('rejects when the component cannot be loaded, and tries again on the next opening', async () => {
    const component = vi.fn(async () => 'C').mockRejectedValueOnce(new Error('Loading chunk 12 failed'));
    const loader = onDemandLoader(component, { feedbackComposer: texts({ en: english }) });
    await expect(loader.load('en')).rejects.toThrow('chunk');
    expect(loader.get('en')).toBeUndefined();
    await expect(loader.load('en')).resolves.toMatchObject({ Component: 'C' });
  });
});

describe('onDemand', () => {
  function Dialog({ open }: { open: boolean }) {
    const t = useTranslations('feedbackComposer.choose');
    return open ? createElement('h2', null, t('title')) : null;
  }
  const make = () => {
    const load = vi.fn(async () => Dialog);
    return { load, Lazy: onDemand({ load, messages: { feedbackComposer: texts({ en: english, de: german }) } }) };
  };
  const render = (Lazy: ReturnType<typeof make>['Lazy'], locale: string, open: boolean) =>
    renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale, messages: { common: { loading: 'Wird geladen' } }, timeZone: 'UTC' } as never,
        createElement(Lazy, { open }),
      ),
    );

  it('draws nothing while closed', () => {
    const { load, Lazy } = make();
    expect(render(Lazy, 'de', false)).toBe('');
    expect(load).not.toHaveBeenCalled();
  });

  it('waits without English, and then shows the reader\'s language', async () => {
    const { load, Lazy } = make();
    const waiting = render(Lazy, 'de', true);
    expect(waiting).toContain('role="status"');
    expect(waiting).toContain('aria-label="Wird geladen"');
    expect(waiting.replace(/<[^>]*>/g, '')).toBe('');
    Lazy.preload('de');
    await vi.waitFor(() => expect(render(Lazy, 'de', true)).toBe('<h2>Was teilen?</h2>'));
    expect(load).toHaveBeenCalledTimes(1);
  });
});
