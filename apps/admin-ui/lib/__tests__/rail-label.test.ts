import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { LOCALE_CODES, type AnyLocaleCode } from '@basefyio/i18n';
import { RailLabel } from '@/components/rail-label';

const label = (locale: AnyLocaleCode) =>
  renderToStaticMarkup(h(NextIntlClientProvider, { locale, messages: {}, timeZone: 'UTC', children: h(RailLabel, null, 'x') }));

describe('the label of a closed side panel', () => {
  it('stands upright in the scripts that are written downwards, and is read from below in every other', () => {
    const upright = LOCALE_CODES.filter((code) => !label(code).includes('rotate(180deg)'));
    expect([...upright].sort()).toEqual(['ja', 'ko', 'zh-Hans']);
    for (const code of LOCALE_CODES) expect(label(code)).toContain('writing-mode:vertical-rl');
  });
});
