// Set a 32-byte key before importing (field-crypto reads the env lazily and caches it).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import { BadGatewayException } from '@nestjs/common';
import { from, of, throwError } from 'rxjs';
import { BuildfyioTeamTokenService } from './buildfyio-team-token.service';
import { BuildfyioUnauthorizedException } from './buildfyio.service';
import { decryptField, encryptField, isEncrypted } from '../../common/crypto/field-crypto';

const TOKEN_URL = 'https://api.buildfyio.com/v1/mcp/token';

/**
 * An in-memory team row behind a Prisma-like mock. `$transaction` runs callbacks one at a time,
 * as the Postgres advisory lock does across pods, so concurrent refreshes queue on it.
 */
function makeDb(row: Record<string, any>) {
  let chain: Promise<unknown> = Promise.resolve();
  const prisma: any = {
    team: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
    },
    $executeRaw: jest.fn(async () => 0),
  };
  prisma.$transaction = jest.fn((fn: any) => {
    const run = chain.then(() => fn(prisma));
    chain = run.catch(() => undefined);
    return run;
  });
  return prisma;
}

function oauthRow(over: Record<string, any> = {}) {
  return {
    id: 't1',
    buildfyioToken: encryptField('bfy_old') as string,
    buildfyioRefreshToken: encryptField('rt_old') as string,
    buildfyioTokenExpiresAt: new Date(Date.now() + 30_000), // inside the 60 s window
    buildfyioAuthMethod: 'oauth',
    buildfyioUser: 'dev@example.com',
    ...over,
  };
}

function httpError(status: number, data?: any) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
}

function build(row: Record<string, any>, post: jest.Mock) {
  const prisma = makeDb(row);
  const config: any = {
    get: (k: string) =>
      ({ 'buildfyio.oauthClientId': 'bfy_client', publicApiUrl: 'https://api.basefyio.test' } as any)[k],
  };
  const svc = new BuildfyioTeamTokenService(prisma, config, { post } as any);
  return { svc, prisma };
}

/** A token endpoint answering with a new pair, after a short delay so callers overlap. */
function rotatingTokenEndpoint() {
  let n = 0;
  return jest.fn(() => {
    n += 1;
    const i = n;
    return from(
      new Promise((r) => setTimeout(r, 20)).then(() => ({
        data: { access_token: `bfy_new${i}`, token_type: 'Bearer', expires_in: 3600, refresh_token: `rt_new${i}` },
      })),
    ) as any;
  });
}

describe('BuildfyioTeamTokenService', () => {
  it('returns the stored token without a refresh while it is valid for more than a minute', async () => {
    const post = jest.fn();
    const { svc } = build(oauthRow({ buildfyioTokenExpiresAt: new Date(Date.now() + 10 * 60_000) }), post);
    await expect(svc.getTeamToken('t1')).resolves.toBe('bfy_old');
    expect(post).not.toHaveBeenCalled();
  });

  it('refreshes an access token that expires within a minute and stores the new pair encrypted', async () => {
    const row = oauthRow();
    const post = jest.fn(() =>
      of({ data: { access_token: 'bfy_new', expires_in: 3600, refresh_token: 'rt_new' } }),
    );
    const { svc, prisma } = build(row, post);

    await expect(svc.getTeamToken('t1')).resolves.toBe('bfy_new');

    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, opts] = (post.mock.calls[0] as any[]);
    expect(url).toBe(TOKEN_URL);
    expect(opts.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'rt_old',
      client_id: 'bfy_client',
    });
    expect(prisma.$executeRaw).toHaveBeenCalled(); // under the team lock
    expect(isEncrypted(row.buildfyioToken)).toBe(true);
    expect(isEncrypted(row.buildfyioRefreshToken)).toBe(true);
    expect(decryptField(row.buildfyioToken)).toBe('bfy_new');
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_new');
    expect(row.buildfyioTokenExpiresAt.getTime()).toBeGreaterThan(Date.now() + 3500_000);
  });

  it('two concurrent callers send exactly ONE refresh (the second re-reads after the lock)', async () => {
    const row = oauthRow();
    const post = rotatingTokenEndpoint();
    const { svc } = build(row, post);

    const [a, b] = await Promise.all([svc.getTeamToken('t1'), svc.getTeamToken('t1')]);

    expect(post).toHaveBeenCalledTimes(1);
    expect(a).toBe('bfy_new1');
    expect(b).toBe('bfy_new1');
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_new1');
  });

  it('two concurrent 401 retries also refresh once', async () => {
    const row = oauthRow({ buildfyioTokenExpiresAt: new Date(Date.now() + 10 * 60_000) });
    const post = rotatingTokenEndpoint();
    const { svc } = build(row, post);
    const call = jest.fn(async (token: string) => {
      if (token === 'bfy_old') throw new BuildfyioUnauthorizedException();
      return `ok:${token}`;
    });

    const out = await Promise.all([
      svc.retryOnUnauthorized('t1', 'bfy_old', call),
      svc.retryOnUnauthorized('t1', 'bfy_old', call),
    ]);

    expect(out).toEqual(['ok:bfy_new1', 'ok:bfy_new1']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('refreshes once on a 401 and retries the call with the new token', async () => {
    const row = oauthRow({ buildfyioTokenExpiresAt: new Date(Date.now() + 10 * 60_000) });
    const post = jest.fn(() =>
      of({ data: { access_token: 'bfy_new', expires_in: 3600, refresh_token: 'rt_new' } }),
    );
    const { svc } = build(row, post);
    const call = jest.fn(async (token: string) => {
      if (token === 'bfy_old') throw new BuildfyioUnauthorizedException();
      return 'ok';
    });

    await expect(svc.withTeamToken('t1', call)).resolves.toEqual({ value: 'ok' });
    expect(call.mock.calls.map((c) => c[0])).toEqual(['bfy_old', 'bfy_new']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a 401 with the new token too is not retried again', async () => {
    const row = oauthRow({ buildfyioTokenExpiresAt: new Date(Date.now() + 10 * 60_000) });
    const post = jest.fn(() =>
      of({ data: { access_token: 'bfy_new', expires_in: 3600, refresh_token: 'rt_new' } }),
    );
    const { svc } = build(row, post);
    const call = jest.fn(async () => {
      throw new BuildfyioUnauthorizedException();
    });
    await expect(svc.withTeamToken('t1', call)).rejects.toBeInstanceOf(BuildfyioUnauthorizedException);
    expect(call).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('invalid_grant marks the connection reconnect-required instead of looping', async () => {
    const row = oauthRow();
    const post = jest.fn(() =>
      throwError(() => httpError(400, { error: 'invalid_grant', error_description: 'refresh token already used' })),
    );
    const { svc } = build(row, post);

    await expect(svc.getTeamToken('t1')).resolves.toBeNull();
    expect(row).toMatchObject({
      buildfyioToken: null,
      buildfyioRefreshToken: null,
      buildfyioTokenExpiresAt: null,
      buildfyioAuthMethod: 'oauth',
      buildfyioUser: 'dev@example.com',
    });

    // Nothing left to send: no second request with the dead refresh token.
    await expect(svc.getTeamToken('t1')).resolves.toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a transient refresh failure keeps the still-valid token and the stored pair', async () => {
    const row = oauthRow();
    const post = jest.fn(() => throwError(() => httpError(503)));
    const { svc } = build(row, post);
    await expect(svc.getTeamToken('t1')).resolves.toBe('bfy_old');
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_old');
  });

  it('a transient refresh failure with an expired token answers 502, keeping the pair', async () => {
    const row = oauthRow({ buildfyioTokenExpiresAt: new Date(Date.now() - 1000) });
    const post = jest.fn(() => throwError(() => new Error('socket hang up')));
    const { svc } = build(row, post);
    await expect(svc.getTeamToken('t1')).rejects.toBeInstanceOf(BadGatewayException);
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_old');
    expect(row.buildfyioAuthMethod).toBe('oauth');
  });

  it('a pasted token is never refreshed: a 401 is passed on', async () => {
    const row = {
      id: 't1',
      buildfyioToken: encryptField('bfy_pasted') as string,
      buildfyioRefreshToken: null,
      buildfyioTokenExpiresAt: null,
      buildfyioAuthMethod: 'token',
    };
    const post = jest.fn();
    const { svc } = build(row, post);
    await expect(
      svc.withTeamToken('t1', async () => {
        throw new BuildfyioUnauthorizedException();
      }),
    ).rejects.toBeInstanceOf(BuildfyioUnauthorizedException);
    expect(post).not.toHaveBeenCalled();
    expect(decryptField(row.buildfyioToken)).toBe('bfy_pasted');
  });

  it('revoke is best effort and never throws', async () => {
    const post = jest.fn(() => throwError(() => httpError(500)));
    const { svc } = build(oauthRow(), post);
    await expect(svc.revoke('rt_old')).resolves.toBeUndefined();
    const [url, body] = post.mock.calls[0] as any[];
    expect(url).toBe('https://api.buildfyio.com/v1/mcp/revoke');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({ token: 'rt_old', client_id: 'bfy_client' });
  });
});
