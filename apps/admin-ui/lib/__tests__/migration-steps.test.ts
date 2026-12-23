import { createElement } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MigrationSteps } from '../../components/migration-steps';
import migration from '../../messages/en/migration.json';

const html = (connected: boolean, picked: boolean, ready: boolean) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'en',
      messages: { migration },
      children: createElement(MigrationSteps, { state: { connected, picked, ready } }),
    }),
  );

describe('MigrationSteps', () => {
  it('names the four steps in order and marks the first undone one as current', () => {
    const out = html(false, false, false);
    const names = ['Source type', 'Test connection', 'Choose data', 'Review and start'];
    names.reduce((at, n) => { const i = out.indexOf(n); expect(i).toBeGreaterThan(at); return i; }, -1);
    expect(out.match(/aria-current="step"/g)).toHaveLength(1);
    expect(out.indexOf('aria-current')).toBeLessThan(out.indexOf('Choose data'));
  });

  it('has no current step once everything is ready', () => {
    expect(html(true, true, true)).not.toContain('aria-current');
  });

  it('does not call data chosen before the connection is tested', () => {
    const out = html(false, true, false);
    expect(out.indexOf('aria-current')).toBeLessThan(out.indexOf('Choose data'));
  });
});
