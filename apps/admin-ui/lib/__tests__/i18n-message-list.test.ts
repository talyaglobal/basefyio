import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { messageList } from '@/lib/i18n/message-list';

describe('messageList', () => {
  const errors: string[] = [];
  const messages = { guide: { page: { tips: { '10': 'tenth', '2': 'second', '1': 'Write {example}' } } } };
  const t = createTranslator({ locale: 'en', messages, namespace: 'guide', onError: (e) => void errors.push(e.message) });

  it('reads the entries in the order of their numbers, as messages', () => {
    expect(messageList(t, 'page.tips', { example: '{{input.id}}' })).toEqual([
      { key: '1', text: 'Write {{input.id}}' },
      { key: '2', text: 'second' },
      { key: '10', text: 'tenth' },
    ]);
  });

  it('is empty for a list a page does not have, without reporting it', () => {
    expect(messageList(t, 'page.items')).toEqual([]);
    expect(errors).toEqual([]);
  });
});
