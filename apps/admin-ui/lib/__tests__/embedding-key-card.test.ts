import { describe, expect, it } from 'vitest';
import { keyCardLabels } from '../embedding-key-card';

describe('keyCardLabels (feedback #91)', () => {
  it('follows the picked provider while the saved one is OpenAI', () => {
    expect(keyCardLabels({ id: 'cohere', name: 'Cohere' }, { provider: 'openai', providerName: 'OpenAI' })).toEqual({
      name: 'Cohere',
      placeholder: 'Cohere API key',
    });
  });

  it('uses the sk- hint only for OpenAI', () => {
    expect(keyCardLabels({ id: 'openai', name: 'OpenAI' }, { provider: 'cohere', providerName: 'Cohere' }).placeholder).toBe('sk-...');
  });

  it('falls back to the saved provider, then to OpenAI', () => {
    expect(keyCardLabels(null, { provider: 'voyage', providerName: 'Voyage AI' })).toEqual({
      name: 'Voyage AI',
      placeholder: 'Voyage AI API key',
    });
    expect(keyCardLabels(null, null)).toEqual({ name: 'OpenAI', placeholder: 'sk-...' });
  });
});
