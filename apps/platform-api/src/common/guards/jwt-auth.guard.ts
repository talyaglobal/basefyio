import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { isPlatformToken } from '../../modules/api-tokens/platform-token.util';
import { isKeycloakUnavailable } from '../auth/keycloak-resilience';
import { coded } from '../errors/coded';

/** The `Bearer …` value of the request, or ''. */
export function bearerOf(req: { headers?: Record<string, unknown> }): string {
  const header = (req?.headers?.authorization || req?.headers?.Authorization) as string | undefined;
  return typeof header === 'string' && /^bearer /i.test(header) ? header.replace(/^bearer /i, '').trim() : '';
}

/**
 * Dashboard session (Keycloak JWT) only. A platform API token (`bf_pat_…`) is refused with 403 and
 * a clear reason instead of the strategy's generic 401: the credential is valid, this route just
 * does not take it. Routes that accept tokens use JwtOrPlatformTokenGuard instead.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    if (isPlatformToken(bearerOf(context.switchToHttp().getRequest()))) {
      throw new ForbiddenException(coded('API_TOKEN_ROUTE_NOT_ALLOWED', 'API tokens are not accepted on this route; it needs a dashboard session.'));
    }
    return super.canActivate(context);
  }

  /**
   * The signing keys could not be fetched from Keycloak (and no earlier ones are kept): 503, so
   * the dashboard retries instead of treating the session as invalid. Nothing is accepted here.
   */
  handleRequest<TUser = any>(err: any, user: any, info: any, context: ExecutionContext, status?: any): TUser {
    if (isKeycloakUnavailable(err)) throw err;
    if (!user && isKeycloakUnavailable(info)) throw info;
    return super.handleRequest(err, user, info, context, status);
  }
}
