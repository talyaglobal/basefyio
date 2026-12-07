import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { ApiKeyGuard } from './api-key.guard';

/**
 * #334: the dashboard tells raw-HTTP callers to send `x-project-id`, but the
 * header was never compared with the key, so a wrong or empty value passed
 * silently (and the usage middleware billed whatever project it named).
 */
describe('ApiKeyGuard and the x-project-id header', () => {
  const OWN = '11111111-1111-4111-8111-111111111111';
  const OTHER = '22222222-2222-4222-8222-222222222222';
  const ANON = 'anon-key';

  function run(headers: Record<string, unknown>) {
    const prisma: any = {
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: OWN, anonKey: ANON, serviceKey: 'service-key', keycloakRealm: 'r', status: 'ACTIVE',
        }),
      },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as any;
    const guard = new ApiKeyGuard(prisma, { get: () => undefined } as unknown as ConfigService, reflector);
    const request: any = { headers: { apikey: ANON, ...headers }, params: {}, query: {}, method: 'GET', originalUrl: '/api/rest/v1/t_ord' };
    return guard.canActivate({
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as any);
  }

  it('without the header the key alone decides', async () => {
    await expect(run({})).resolves.toBe(true);
  });

  it("the key's own project id passes", async () => {
    await expect(run({ 'x-project-id': OWN })).resolves.toBe(true);
  });

  it('another project id is a 400 naming the mismatch', async () => {
    const err = await run({ 'x-project-id': OTHER }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe('x-project-id does not match the API key');
  });

  it('the all-zero id and an empty value are refused too', async () => {
    await expect(run({ 'x-project-id': '00000000-0000-0000-0000-000000000000' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ 'x-project-id': '  ' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a path-scoped request (/api/p/<id>/...) is left to the route', async () => {
    await expect(run({ 'x-project-id': OTHER, 'x-bf-project': OTHER })).resolves.toBe(true);
  });
});
