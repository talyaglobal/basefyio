import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const PROVIDER_TOKEN_HEADER = 'x-provider-token';

/**
 * A GitHub or Vercel token sent along to list what it can reach: the `x-provider-token` header, or the older
 * `?token=` parameter. An address ends up in access logs and browser history, a header does not.
 */
export function providerTokenOf(req: { headers?: Record<string, unknown>; query?: Record<string, unknown> }): string {
  const header = req.headers?.[PROVIDER_TOKEN_HEADER];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const query = req.query?.token;
  return typeof query === 'string' ? query.trim() : '';
}

export const ProviderToken = createParamDecorator((_: unknown, ctx: ExecutionContext) => providerTokenOf(ctx.switchToHttp().getRequest()));
