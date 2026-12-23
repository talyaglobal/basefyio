import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import common from '../../messages/en/common.json';
import trash from '../../messages/en/trash.json';
import { DELETE_REASONS } from '@/components/move-to-trash-dialog';
import { knownProjectStatus, projectStatusText } from '../project-status';
import { projectStatusLabel } from '../utils';

const t = createTranslator({ locale: 'en', messages: { common }, namespace: 'common.projectState' });

describe('projectStatusText', () => {
  it('says the words the pages that are not translated yet still take from lib/utils.ts', () => {
    for (const status of ['ACTIVE', 'PAUSED', 'DEACTIVATED', 'DELETED', 'PROVISIONING', 'FAILED']) {
      expect(projectStatusText(status, t)).toBe(projectStatusLabel(status));
      expect(projectStatusText(status, t, 'badge')).toBe(projectStatusLabel(status).toUpperCase());
    }
  });

  it('shows a status it does not know as the API writes it', () => {
    expect(knownProjectStatus('ARCHIVED')).toBeNull();
    expect(projectStatusText('ARCHIVED', t)).toBe('Archived');
    expect(projectStatusText('ARCHIVED', t, 'badge')).toBe('ARCHIVED');
    expect(projectStatusText(null, t)).toBe('');
  });
});

describe('DELETE_REASONS', () => {
  it('sends the English of the reason the customer reads', () => {
    expect(Object.fromEntries(DELETE_REASONS.map((r) => [r.code, r.sent]))).toEqual(trash.reasons);
  });
});
