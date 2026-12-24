import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';

/** The page that replaces the root layout: no provider, so it carries its own texts. */
describe('global error page', () => {
  afterEach(() => vi.unstubAllGlobals());
  const render = (error: Error & { digest?: string }) => renderToStaticMarkup(createElement(GlobalError, { error, reset: () => {} }));
  const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

  it('is complete in English without loading anything', () => {
    expect(words(render(new Error('x')))).toBe(
      '|Something went wrong|An unexpected error occurred. Please try again. If it keeps happening, contact support.|Try again|Go to the dashboard|',
    );
    expect(words(render(Object.assign(new Error('x'), { digest: '4711' })))).toContain('contact support and quote reference 4711.');
  });

  it('shows no English before the text of another language has arrived', () => {
    vi.stubGlobal('document', { documentElement: { lang: 'de' }, cookie: '' });
    const html = render(new Error('x'));
    expect(html).toContain('lang="de"');
    expect(words(html)).toBe('|');
  });
});
