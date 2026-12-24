import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmbeddingDisclosure } from '@/lib/embeddings';
import type { Translator } from '@/lib/i18n/translator';
import de from '../../messages/de/embeddings.json';

const t = createTranslator({ locale: 'de', messages: { embeddings: de } as never, namespace: 'embeddings' as never }) as unknown as Translator<'embeddings'>;
const words = de.disclosure;

/** The module as a page in German has it: uiLocale() reads <html lang>. */
async function onGermanPage() {
  vi.resetModules();
  vi.stubGlobal('document', { documentElement: { lang: 'de' } });
  return import('../i18n/embedding-disclosure');
}
afterEach(() => vi.unstubAllGlobals());

describe('embedding disclosure', () => {
  it('names the country of a provider in the language of the interface', async () => {
    const { providerRegion } = await onGermanPage();
    expect(providerRegion({ id: 'openai' }, { code: 'US', label: 'United States' }, t)).toBe('Vereinigte Staaten');
    expect(providerRegion({ id: 'openrouter' }, { code: 'US', label: 'United States (OpenRouter; …)' }, t))
      .toBe(words.region.openrouter.replace('{region}', 'Vereinigte Staaten'));
  });

  it('says whose server a self-hosted provider runs on', async () => {
    const { providerRegion } = await onGermanPage();
    const ollama = { id: 'ollama', endpointHost: 'ai.example.com' };
    expect(providerRegion(ollama, { code: null, label: 'x', site: 'platform' }, t)).toBe(words.region.platform.replace('{region}', words.region.unspecified));
    expect(providerRegion(ollama, { code: null, label: 'x', site: 'customer' }, t)).toBe(words.region.customer.replace('{host}', 'ai.example.com'));
    // An API that does not say whose server it is: its own sentence.
    expect(providerRegion(ollama, { code: null, label: 'Self-hosted at ai.example.com' }, t)).toBe('Self-hosted at ai.example.com');
  });

  it('does not put an English "not specified" into the storage line', async () => {
    const { storageRegion } = await onGermanPage();
    expect(storageRegion({ code: null, label: 'not specified' }, t)).toBe(`· ${words.region.unspecified}`);
    expect(storageRegion({ code: 'DE', label: 'Germany' }, t)).toContain('Deutschland');
  });

  it('keeps the statement of the API for a provider the catalog does not know', async () => {
    const { retentionText } = await onGermanPage();
    const of = (id: string) => ({ provider: { id }, processing: { retention: 'Kept for a day.' } }) as EmbeddingDisclosure;
    expect(retentionText(of('openai'), t)).toBe(words.retention.openai);
    expect(retentionText(of('newcomer'), t)).toBe('Kept for a day.');
  });
});
