import { createElement as h } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { installTinyDom, mount, textOf } from './support/tiny-dom';
import common from '../../messages/ja/common.json';

installTinyDom();

/** Chromium writes "Choose file / No file chosen" in its own language: the field carries our words instead. */
async function field(fileName: string) {
  const { FileInput } = await import('../../components/ui/file-input');
  const { container } = await mount(
    h(NextIntlClientProvider, { locale: 'ja', messages: { common }, timeZone: 'UTC', children: h(FileInput, { id: 'zip', fileName, onChange: vi.fn() }) }),
  );
  const [input] = container.all('input');
  const key = Object.keys(input).find((k) => k.startsWith('__reactProps$'))!;
  const props = (input as unknown as Record<string, { onClick: (e: unknown) => void }>)[key];
  const target = { value: 'C:\\fakepath\\a.zip' };
  props.onClick({ currentTarget: target });
  return { text: textOf(container), label: container.all('label')[0], input, target };
}

it('says in the language of the interface that no file is chosen, on a label of the real input', async () => {
  const { text, label, input, target } = await field('');
  expect(text).toBe(common.ui.chooseFile + common.ui.noFile);
  expect(label.getAttribute('for')).toBe(input.getAttribute('id'));
  // The owner refused or dropped the file: choosing the same one again must count as a change.
  expect(target.value).toBe('');
});

it('shows the chosen file and keeps it when the picker is opened again', async () => {
  const { text, target } = await field('a.zip');
  expect(text).toBe(`${common.ui.chooseFile}a.zip`);
  expect(target.value).not.toBe('');
});
