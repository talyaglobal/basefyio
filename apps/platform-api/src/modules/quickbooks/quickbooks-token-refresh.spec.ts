import axios from 'axios';
import { QuickbooksService } from './quickbooks.service';

jest.mock('axios');
const post = (axios as jest.Mocked<typeof axios>).post;

const prevKey = process.env.QB_ENCRYPTION_KEY;
beforeAll(() => void (process.env.QB_ENCRYPTION_KEY = 'a-test-key-of-enough-length'));
afterAll(() => {
  if (prevKey === undefined) delete process.env.QB_ENCRYPTION_KEY;
  else process.env.QB_ENCRYPTION_KEY = prevKey;
});

function setup() {
  let row: any;
  const prisma = {
    quickbooksConnection: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: any) => (row = { ...row, ...data })),
    },
  };
  const svc: any = new QuickbooksService(prisma as any, { get: () => 'x' } as any, {} as any);
  const set = (access: string, refresh: string, inMs: number) =>
    (row = { ...row, realmId: 'r1', refreshExpiresAt: null, accessToken: svc.encrypt(access), refreshToken: svc.encrypt(refresh), expiresAt: new Date(Date.now() + inMs) });
  set('old', 'refresh-1', -1000);
  return { svc, set };
}

describe('QuickbooksService: refreshing the access token', () => {
  beforeEach(() => post.mockReset());

  it('sales recorded at the same moment share one refresh', async () => {
    const { svc } = setup();
    post.mockResolvedValue({ data: { access_token: 'new', refresh_token: 'refresh-2', expires_in: 3600 } });
    const got = await Promise.all([1, 2, 3, 4].map(() => svc.getValidToken()));
    expect(got).toEqual(Array(4).fill({ accessToken: 'new', realmId: 'r1' }));
    expect(post).toHaveBeenCalledTimes(1);
    await svc.getValidToken();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('uses the token another replica stored when its own refresh is refused', async () => {
    const { svc, set } = setup();
    post.mockImplementation(async () => {
      set('theirs', 'refresh-2', 3_600_000);
      throw new Error('invalid_grant');
    });
    await expect(svc.getValidToken()).resolves.toEqual({ accessToken: 'theirs', realmId: 'r1' });
  });

  it('a refused refresh is reported, and the next call tries again', async () => {
    const { svc } = setup();
    post.mockRejectedValueOnce(new Error('invalid_grant'));
    await expect(svc.getValidToken()).rejects.toThrow('invalid_grant');
    post.mockResolvedValue({ data: { access_token: 'new', refresh_token: 'refresh-2' } });
    await expect(svc.getValidToken()).resolves.toMatchObject({ accessToken: 'new' });
  });
});
