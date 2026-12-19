import { BadRequestException } from '@nestjs/common';
import { ProjectSdkAuthController } from './project-sdk-auth.controller';

describe('ProjectSdkAuthController forgot/reset validation (#413)', () => {
  const forgotPassword = jest.fn().mockResolvedValue({ ok: true });
  const resetPassword = jest.fn().mockResolvedValue({ ok: true });
  const controller = new ProjectSdkAuthController(
    { forgotPassword, resetPassword } as any, {} as any, {} as any, { assertHuman: async () => undefined } as any,
  );
  const req: any = { apiKeyPayload: { projectId: 'p1' }, ip: '1.2.3.4', socket: {} };

  beforeEach(() => { forgotPassword.mockClear(); resetPassword.mockClear(); });

  it.each([undefined, {}, { email: 5 }, { email: ' ' }])('forgot-password answers 400 for %j', async (body) => {
    await expect(controller.forgotPassword(req, body as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(forgotPassword).not.toHaveBeenCalled();
  });

  it.each([
    undefined, {}, { email: 'a@b.co' }, { otp: '123456' }, { otp: 5, newPassword: 'x' },
    { otp: '123456', newPassword: 'x', email: 7 }, { email: 'a@b.co', token: 't', password: 'p' },
  ])('reset-password answers 400 for %j', async (body) => {
    await expect(controller.resetPassword(req, body as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(resetPassword).not.toHaveBeenCalled();
  });

  it('accepts otp or code and passes them through', async () => {
    await controller.resetPassword(req, { otp: '123456', newPassword: 'pw' });
    await controller.resetPassword(req, { code: '654321', newPassword: 'pw', email: 'a@b.co' });
    // The client IP goes along for the per-IP limit on wrong codes (#564).
    expect(resetPassword).toHaveBeenNthCalledWith(1, 'p1', '123456', 'pw', undefined, '1.2.3.4');
    expect(resetPassword).toHaveBeenNthCalledWith(2, 'p1', '654321', 'pw', 'a@b.co', '1.2.3.4');
  });
});
