import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import * as RadixDialog from '@radix-ui/react-dialog';
import { DatabaseTypeStep } from '../../components/create-project-type-step';
import createProject from '../../messages/en/createProject.json';

const noop = () => {};
const render = (importsDisabled?: boolean) =>
  renderToStaticMarkup(
    React.createElement(
      // The step renders Dialog parts, so it needs a Dialog root as in the app.
      RadixDialog.Root,
      { open: true },
      React.createElement(NextIntlClientProvider, {
        locale: 'en',
        messages: { createProject },
        children: React.createElement(DatabaseTypeStep, {
          databaseType: null,
          onSelect: noop,
          onAdvisor: noop,
          onMigrate: noop,
          onImportZip: noop,
          onCancel: noop,
          onContinue: noop,
          importsDisabled,
        }),
      }),
    ),
  );

const tile = (html: string, title: string) => {
  const m = html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${title}(?:(?!</button>).)*</button>`, 's'));
  return m?.[0] ?? '';
};

describe('create project step 1 import tiles at the project limit', () => {
  it('disables both tiles when the organization is at its project limit', () => {
    const html = render(true);
    expect(tile(html, 'Migration from other databases')).toMatch(/\sdisabled(=|\s|>)/);
    expect(tile(html, 'Import from ZIP')).toMatch(/\sdisabled(=|\s|>)/);
  });

  it('keeps them enabled below the limit', () => {
    const html = render(false);
    expect(tile(html, 'Migration from other databases')).not.toMatch(/\sdisabled(=|\s|>)/);
    expect(tile(html, 'Import from ZIP')).not.toMatch(/\sdisabled(=|\s|>)/);
  });
});
