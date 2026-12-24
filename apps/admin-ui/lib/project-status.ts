import type { Translator } from '@/lib/i18n/translator';
import { projectStatusLabel } from '@/lib/utils';

const STATUSES = ['ACTIVE', 'PAUSED', 'DEACTIVATED', 'DELETED', 'PROVISIONING', 'FAILED'] as const;
export type KnownProjectStatus = (typeof STATUSES)[number];

/** The status when the catalogs have words for it; null for one that only a newer API knows. */
export function knownProjectStatus(status: string | null | undefined): KnownProjectStatus | null {
  return STATUSES.find((s) => s === status) ?? null;
}

/**
 * The word for a project status in the reader's language, the same in a list, on a card and on a
 * badge. PAUSED and DEACTIVATED are one state to a customer and share a word.
 * A status without a message is shown as the API writes it, in English.
 */
export function projectStatusText(
  status: string | null | undefined,
  t: Translator<'common.projectState'>,
): string {
  const known = knownProjectStatus(status);
  return known ? t(`name.${known}`) : projectStatusLabel(status);
}
