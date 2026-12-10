import { restoreMaskedHeaders } from './flows.service';
import type { FlowAction } from './flow.types';

const http = (url: string, headers: Record<string, string>): FlowAction => ({ type: 'http.request', url, headers });

describe('flows: editing a flow keeps masked header values (#165)', () => {
  const stored = [http('https://a.example/h', { Authorization: 'Bearer real', 'X-Trace': '1' })];

  it('puts the stored value back for the same URL', () => {
    const out = restoreMaskedHeaders([http('https://a.example/h', { Authorization: '***', 'X-Trace': '2' })], stored);
    expect(out[0].headers).toEqual({ Authorization: 'Bearer real', 'X-Trace': '2' });
  });

  it('finds the value after the actions were reordered', () => {
    const next = [{ type: 'log', message: 'x' } as FlowAction, http('https://a.example/h', { authorization: '***' })];
    expect(restoreMaskedHeaders(next, stored)[1].headers).toEqual({ authorization: 'Bearer real' });
  });

  it.each(['https://evil.example/h', 'https://a.example/other'])('never carries the secret to %s', (url) => {
    expect(() => restoreMaskedHeaders([http(url, { Authorization: '***' })], stored)).toThrow(
      'Enter the value of the Authorization header again (action 1)',
    );
  });

  it('restores every header named like a credential, not only the six fixed names', () => {
    const own = [http('https://a.example/h', { apikey: 'k1', Cookie: 'sid=1', 'X-Access-Token': 't1' })];
    const out = restoreMaskedHeaders([http('https://a.example/h', { apikey: '***', Cookie: '***', 'X-Access-Token': '***' })], own);
    expect(out[0].headers).toEqual({ apikey: 'k1', Cookie: 'sid=1', 'X-Access-Token': 't1' });
    expect(() => restoreMaskedHeaders([http('https://evil.example/h', { apikey: '***' })], own)).toThrow('apikey');
  });

  it('keeps a newly typed value, and *** on a header that is never masked', () => {
    const out = restoreMaskedHeaders([http('https://b.example/', { Authorization: 'Bearer new', 'X-Note': '***' })], stored);
    expect(out[0].headers).toEqual({ Authorization: 'Bearer new', 'X-Note': '***' });
  });
});
