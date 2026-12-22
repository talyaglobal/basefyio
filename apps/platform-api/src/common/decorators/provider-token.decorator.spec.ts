import { providerTokenOf } from './provider-token.decorator';

describe('providerTokenOf', () => {
  it('prefers the header and still reads the older query parameter', () => {
    expect(providerTokenOf({ headers: { 'x-provider-token': ' h ' }, query: { token: 'q' } })).toBe('h');
    expect(providerTokenOf({ headers: {}, query: { token: 'q' } })).toBe('q');
    expect(providerTokenOf({ headers: { 'x-provider-token': '  ' }, query: { token: 'q' } })).toBe('q');
  });

  it('is empty without a token, and for a repeated parameter', () => {
    expect(providerTokenOf({})).toBe('');
    expect(providerTokenOf({ headers: {}, query: { token: ['a', 'b'] } })).toBe('');
  });
});
