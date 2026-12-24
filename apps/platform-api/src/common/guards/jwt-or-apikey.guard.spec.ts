import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { projectDeactivated, projectActivating } from '../project-hold';
import { JwtOrApiKeyGuard } from './jwt-or-apikey.guard';

function ctx(req: Record<string, unknown>): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

describe('JwtOrApiKeyGuard', () => {
  const jwt = { canActivate: jest.fn() };
  const apiKey = { canActivate: jest.fn().mockResolvedValue(true) };
  const guard = new JwtOrApiKeyGuard(jwt as never, apiKey as never);
  beforeEach(() => apiKey.canActivate.mockClear());

  it('hands a key in the apikey header to the API key guard', async () => {
    await expect(guard.canActivate(ctx({ headers: { apikey: 'k' }, query: {} }))).resolves.toBe(true);
    expect(apiKey.canActivate).toHaveBeenCalled();
  });

  it('hands a key in the query string to the API key guard (<img src> and download links)', async () => {
    await expect(guard.canActivate(ctx({ headers: {}, query: { apikey: 'k' } }))).resolves.toBe(true);
    expect(apiKey.canActivate).toHaveBeenCalled();
  });

  it.each([projectDeactivated('plan_limit'), projectActivating()])(
    'passes on why the project stays closed instead of a generic 401',
    async (err) => {
      apiKey.canActivate.mockRejectedValueOnce(err);
      await expect(guard.canActivate(ctx({ headers: { apikey: 'k' }, query: {} }))).rejects.toBe(err);
    },
  );

  it('a dashboard session never reaches the key guard, so it opens no project', async () => {
    jwt.canActivate.mockResolvedValueOnce(true);
    await expect(guard.canActivate(ctx({ headers: { authorization: 'Bearer s', apikey: 'k' }, query: {} }))).resolves.toBe(true);
    expect(apiKey.canActivate).not.toHaveBeenCalled();
  });

  it('refuses a request with no credentials', async () => {
    await expect(guard.canActivate(ctx({ headers: {}, query: {} }))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(apiKey.canActivate).not.toHaveBeenCalled();
  });
});
