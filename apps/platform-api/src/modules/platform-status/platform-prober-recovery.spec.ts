import { PLATFORM_VERSION } from '../../common/utils/running-release';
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

describe('deploy marks', () => {
  const saved = process.env.IMAGE_TAG;
  afterEach(() => {
    if (saved === undefined) delete process.env.IMAGE_TAG;
    else process.env.IMAGE_TAG = saved;
  });
  const boot = async (tag: string | undefined, last: string | null) => {
    if (tag === undefined) delete process.env.IMAGE_TAG;
    else process.env.IMAGE_TAG = tag;
    const recordDeploy = jest.fn(async () => undefined);
    const prisma: any = { platformDeployMarker: { findFirst: jest.fn(async () => (last ? { imageTag: last } : null)) } };
    const svc = new PlatformProberService(
      { recordDeploy } as any, prisma, {} as any, {} as any, {} as any, {} as any, {} as any, { claim: async () => true } as any,
    );
    svc.onApplicationBootstrap();
    await new Promise((r) => setImmediate(r));
    return recordDeploy;
  };
  const version = `v${PLATFORM_VERSION}`;

  it('names the version when the tag only says "latest", and marks every new release', async () => {
    expect(await boot('latest', 'v0.0.1')).toHaveBeenCalledWith(version, 'API started');
    expect(await boot('latest', null)).toHaveBeenCalledWith(version, 'API started');
    expect(await boot('abc123', version)).toHaveBeenCalledWith('abc123', 'API started');
  });

  it('leaves no mark when another replica of the running release starts, or outside an image', async () => {
    expect(await boot('latest', version)).not.toHaveBeenCalled();
    expect(await boot(undefined, null)).not.toHaveBeenCalled();
  });
});
