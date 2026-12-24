import { BillingService, STUDENT_OTP_MAX_ATTEMPTS } from './billing.service';

/** The emailed student code allows a few wrong guesses only (SEC-1218-16). */
function makeService() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
  };
  const prisma = { subscription: { update: jest.fn().mockResolvedValue({}) } };
  const email = { sendStudentVerifyEmail: jest.fn().mockResolvedValue(undefined) };
  const service = new BillingService(prisma as any, {} as any, {} as any, redis as any, email as any, {} as any, {} as any) as any;
  jest.spyOn(service, 'assertTeamOwner').mockResolvedValue(undefined);
  jest.spyOn(service, 'checkStudentEligibility').mockResolvedValue(true);
  return { service, store, prisma, email };
}

const KEY = 'student_otp:t1:a@uni.edu';

describe('student verification code attempts', () => {
  it('voids the code after too many wrong guesses, so the right code no longer works', async () => {
    const { service, store, prisma } = makeService();
    store.set(KEY, '123456');
    for (let i = 1; i < STUDENT_OTP_MAX_ATTEMPTS; i++) {
      await expect(service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '000000')).resolves.toMatchObject({ verified: false });
    }
    await expect(service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '000000')).resolves.toMatchObject({
      verified: false,
      messageCode: 'TOO_MANY_CODES',
      message: expect.stringMatching(/Too many wrong codes/),
    });
    await expect(service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '123456')).resolves.toMatchObject({ verified: false, messageCode: 'CODE_EXPIRED' });
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('still accepts the right code after a few typos', async () => {
    const { service, store, prisma } = makeService();
    store.set(KEY, '123456');
    await expect(service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '111111')).resolves.toMatchObject({ messageCode: 'CODE_WRONG' });
    await service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '222222');
    await expect(service.confirmStudentOtp('t1', 'u1', 'a@uni.edu', '123456')).resolves.toMatchObject({ verified: true, messageCode: 'VERIFIED' });
    expect(prisma.subscription.update).toHaveBeenCalledTimes(1);
    expect(store.has(`${KEY}:fails`)).toBe(false);
  });

  it('a new code resets the attempt budget', async () => {
    const { service, store } = makeService();
    store.set(`${KEY}:fails`, '4');
    await expect(service.requestStudentOtp('t1', 'u1', 'a@uni.edu')).resolves.toMatchObject({ otpSent: true, messageCode: 'CODE_SENT' });
    expect(store.has(`${KEY}:fails`)).toBe(false);
  });

  it('sends no code to an address that is not academic', async () => {
    const { service, email } = makeService();
    service.checkStudentEligibility.mockResolvedValue(false);
    await expect(service.requestStudentOtp('t1', 'u1', 'a@shop.com')).resolves.toMatchObject({ otpSent: false, messageCode: 'NOT_ACADEMIC' });
    expect(email.sendStudentVerifyEmail).not.toHaveBeenCalled();
  });
});
