import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import embeddings from '../../messages/en/embeddings.json';
import { keyCardLabels } from '../embedding-key-card';

const t = createTranslator({ locale: 'en', namespace: 'embeddings.key', messages: { embeddings } });

describe('keyCardLabels (feedback #91)', () => {
  it('follows the picked provider while the saved one is OpenAI', () => {
    expect(keyCardLabels({ id: 'cohere', name: 'Cohere' }, { provider: 'openai', providerName: 'OpenAI' }, t)).toEqual({
      name: 'Cohere',
      placeholder: 'Cohere API key',
    });
  });

  it('uses the sk- hint only for OpenAI', () => {
    expect(keyCardLabels({ id: 'openai', name: 'OpenAI' }, { provider: 'cohere', providerName: 'Cohere' }, t).placeholder).toBe('sk-...');
  });

  it('falls back to the saved provider, then to OpenAI', () => {
    expect(keyCardLabels(null, { provider: 'voyage', providerName: 'Voyage AI' }, t)).toEqual({
      name: 'Voyage AI',
      placeholder: 'Voyage AI API key',
    });
    expect(keyCardLabels(null, null, t)).toEqual({ name: 'OpenAI', placeholder: 'sk-...' });
  });
});
