import { describe, expect, it } from 'vitest';
import { apiTokenState } from '../api-token-state';

const NOW = Date.parse('2026-12-19T10:00:00Z');

describe('apiTokenState (#535)', () => {
  it('is active without an expiry or before it', () => {
    expect(apiTokenState({ status: 'active', expiresAt: null }, NOW)).toBe('active');
    expect(apiTokenState({ status: 'active', expiresAt: '2026-12-20T00:00:00Z' }, NOW)).toBe('active');
  });
  it('is expired once the expiry has passed, although the stored status is still active', () => {
    expect(apiTokenState({ status: 'active', expiresAt: '2026-12-18T00:00:00Z' }, NOW)).toBe('expired');
  });
  it('a revoked token stays revoked', () => {
    expect(apiTokenState({ status: 'revoked', expiresAt: '2026-12-18T00:00:00Z' }, NOW)).toBe('revoked');
  });
});
