import { PlatformProberService } from './platform-prober.service';

describe('PlatformProberService recovery mail', () => {
  it('e-mails every ROOT user when an auto incident resolves', async () => {
    const sendRawHtml = jest.fn().mockResolvedValue(undefined);
    const prisma: any = {
      platformAlert: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: { findMany: jest.fn().mockResolvedValue([{ email: 'a@x.test' }, { email: 'b@x.test' }]) },
    };
    const svc = new PlatformProberService(
      {} as any, prisma, {} as any, { sendRawHtml } as any, {} as any, {} as any, {} as any,
    );
    await (svc as any).announceUp('auth');
    expect(sendRawHtml).toHaveBeenCalledTimes(2);
    expect(sendRawHtml.mock.calls[0][1]).toBe('[ROOT Alert] Auth is up');
  });
});
