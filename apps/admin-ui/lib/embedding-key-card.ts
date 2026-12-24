/**
 * Title and placeholder of the embeddings "API key" card (feedback #91). They follow the provider
 * picked in the dropdown, not only the saved one, so choosing Cohere never shows "OpenAI API key".
 */
import type { Translator } from '@/lib/i18n/translator';

export function keyCardLabels(
  picked: { id: string; name: string } | null,
  saved: { provider?: string | null; providerName?: string | null } | null,
  t: Translator<'embeddings.key'>,
): { name: string; placeholder: string } {
  const id = picked?.id ?? saved?.provider ?? 'openai';
  const name = picked?.name ?? saved?.providerName ?? 'OpenAI';
  return { name, placeholder: id === 'openai' ? 'sk-...' : t('placeholder', { name }) };
}
