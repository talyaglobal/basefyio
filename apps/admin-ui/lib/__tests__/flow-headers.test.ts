import { describe, expect, it } from 'vitest';
import { isSecretHeader, needsSecretAgain, secretHeaderNames, withSecretHeader, withoutHeader } from '../flow-headers';
import type { FlowAction } from '../types';

const action: FlowAction = {
  type: 'http.request',
  url: 'https://a.example/h',
  headers: { Authorization: '***', 'X-Trace': '1' },
};

describe('flow secret headers in the edit form (#165)', () => {
  it('lists only the headers the API masks', () => {
    expect(secretHeaderNames(action)).toEqual(['Authorization']);
  });

  it('treats every header named like a credential as secret, as the API does', () => {
    for (const name of ['apikey', 'api-key', 'Cookie', 'X-Access-Token', 'X-Webhook-Secret', 'Proxy-Authorization']) {
      expect(isSecretHeader(name)).toBe(true);
    }
    for (const name of ['Content-Type', 'Accept', 'X-Trace', 'User-Agent']) {
      expect(isSecretHeader(name)).toBe(false);
    }
  });

  it('asks for the value again only when the URL changed', () => {
    expect(needsSecretAgain(action, 'Authorization', [action])).toBe(false);
    expect(needsSecretAgain({ ...action, url: 'https://b.example/h' }, 'Authorization', [action])).toBe(true);
  });

  it('sends a typed value, and the mask again when the field is emptied', () => {
    expect(withSecretHeader(action, 'Authorization', 'Bearer new')).toEqual({ Authorization: 'Bearer new', 'X-Trace': '1' });
    expect(withSecretHeader(action, 'Authorization', '')).toEqual(action.headers);
  });

  it('removes a header without touching the others', () => {
    expect(withoutHeader(action, 'Authorization')).toEqual({ 'X-Trace': '1' });
  });
});
