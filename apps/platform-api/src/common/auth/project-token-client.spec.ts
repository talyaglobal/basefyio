import {
  AAL2_MINT_CLAIM,
  aal2HardeningMode,
  azpCheckMode,
  demoteToAal1,
  isProjectTokenClient,
  isUnmintedAal2,
  screenProjectToken,
} from './project-token-client';

const R = 'bf-demo';

describe('project-token-client (SEC-1218-22)', () => {
  it('modes default to the secure value; only the documented words relax them', () => {
    expect(azpCheckMode(undefined)).toBe('enforce');
    expect(azpCheckMode('LOG')).toBe('log');
    expect(azpCheckMode('off')).toBe('enforce');
    expect(aal2HardeningMode(undefined)).toBe('on');
    expect(aal2HardeningMode('')).toBe('on');
    expect(aal2HardeningMode('log')).toBe('log');
    for (const v of ['off', 'false', '0', ' OFF ']) expect(aal2HardeningMode(v)).toBe('off');
  });

  it('only the two public clients of the same realm count; a missing azp does not', () => {
    expect(isProjectTokenClient(R, `${R}-anon`)).toBe(true);
    expect(isProjectTokenClient(R, `${R}-anon-aal2`)).toBe(true);
    for (const azp of ['admin-cli', 'account-console', 'security-admin-console', `${R}-service`, 'other-anon', undefined, 7]) {
      expect(isProjectTokenClient(R, azp)).toBe(false);
    }
  });

  it('an aal2 token is minted only with a non-empty bf_mint claim', () => {
    expect(isUnmintedAal2(R, { azp: `${R}-anon-aal2` })).toBe(true);
    expect(isUnmintedAal2(R, { azp: `${R}-anon-aal2`, [AAL2_MINT_CLAIM]: '' })).toBe(true);
    expect(isUnmintedAal2(R, { azp: `${R}-anon-aal2`, [AAL2_MINT_CLAIM]: ['x'] })).toBe(true);
    expect(isUnmintedAal2(R, { azp: `${R}-anon-aal2`, [AAL2_MINT_CLAIM]: 'admin-id' })).toBe(false);
    // The aal1 client is never "unminted aal2", whatever it says.
    expect(isUnmintedAal2(R, { azp: `${R}-anon`, aal: 'aal2' })).toBe(false);
  });

  it('demotion rewrites aal and drops amr, keeping identity claims', () => {
    expect(demoteToAal1({ sub: 'u', aal: 'aal2', amr: [{ method: 'totp' }], email: 'e' })).toEqual({ sub: 'u', aal: 'aal1', email: 'e' });
  });

  describe('screenProjectToken', () => {
    const on = { azp: 'enforce', aal2: 'on' } as const;

    it('rejects a token of another client, and notes it', () => {
      const note = jest.fn();
      expect(screenProjectToken(R, { azp: 'admin-cli', sub: 'u' }, on, note)).toEqual({ verdict: 'reject', reason: 'issued to admin-cli' });
      expect(note).toHaveBeenCalledWith('foreign-client', 'issued to admin-cli');
      expect(screenProjectToken(R, { sub: 'u' }, on)).toMatchObject({ verdict: 'reject' });
    });

    it('PROJECT_TOKEN_AZP_CHECK=log admits it unchanged', () => {
      const note = jest.fn();
      const claims = { azp: 'admin-cli', sub: 'u' };
      expect(screenProjectToken(R, claims, { azp: 'log', aal2: 'on' }, note)).toEqual({ verdict: 'accept', claims });
      expect(note).toHaveBeenCalledTimes(1);
    });

    it('passes an aal1 token and a minted aal2 token unchanged', () => {
      const aal1 = { azp: `${R}-anon`, aal: 'aal1', sub: 'u' };
      const minted = { azp: `${R}-anon-aal2`, aal: 'aal2', amr: [{ method: 'totp' }], [AAL2_MINT_CLAIM]: 'admin-id', sub: 'u' };
      expect(screenProjectToken(R, aal1, on)).toEqual({ verdict: 'accept', claims: aal1 });
      expect(screenProjectToken(R, minted, on)).toEqual({ verdict: 'accept', claims: minted });
    });

    it('reads an unminted aal2 token as aal1 (on), keeps it and notes it (log), ignores it (off)', () => {
      const unminted = { azp: `${R}-anon-aal2`, aal: 'aal2', amr: [{ method: 'totp' }], sub: 'u' };
      expect(screenProjectToken(R, unminted, on)).toEqual({ verdict: 'accept', claims: { azp: `${R}-anon-aal2`, aal: 'aal1', sub: 'u' } });
      const note = jest.fn();
      expect(screenProjectToken(R, unminted, { azp: 'enforce', aal2: 'log' }, note)).toEqual({ verdict: 'accept', claims: unminted });
      expect(note).toHaveBeenCalledWith('unminted-aal2', expect.stringContaining('without bf_mint'));
      const quiet = jest.fn();
      expect(screenProjectToken(R, unminted, { azp: 'enforce', aal2: 'off' }, quiet)).toEqual({ verdict: 'accept', claims: unminted });
      expect(quiet).not.toHaveBeenCalled();
    });
  });
});
