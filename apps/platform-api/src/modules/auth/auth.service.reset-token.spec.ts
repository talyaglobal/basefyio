import { createHash } from 'crypto';
import { AuthService } from './auth.service';

const TOKEN = 'a'.repeat(64);
const DIGEST = 'sha256:' + createHash('sha256').update(TOKEN).digest('hex');

function build(stored: string) {
  const row = { id: 'r', token: stored, usedAt: null, expiresAt: new Date(Date.now() + 60_000) };
  const svc: any = Object.create(AuthService.prototype);
  svc.prisma = { passwordResetToken: { findUnique: jest.fn(async ({ where }: any) => (where.token === stored ? row : null)) } };
  return svc as AuthService;
}

describe('password reset token lookup', () => {
  it.each([['as it is', TOKEN], ['as a digest', DIGEST]])('finds a link whose token is stored %s', async (_n, stored) => {
    expect(await build(stored).verifyResetToken(TOKEN)).toEqual({ valid: true });
  });

  it('refuses the stored digest as a token, an unknown token and an empty one', async () => {
    const svc = build(DIGEST);
    expect(await svc.verifyResetToken(DIGEST)).toEqual({ valid: false });
    expect(await svc.verifyResetToken('b'.repeat(64))).toEqual({ valid: false });
    expect(await svc.verifyResetToken('')).toEqual({ valid: false });
    await expect(svc.resetPassword(DIGEST, 'x')).rejects.toMatchObject({ status: 400 });
  });
});
