import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface JwtPayload {
  sub: string;
  email: string;
  preferred_username: string;
  roles: string[];
  given_name?: string;
  family_name?: string;
  name?: string;
  /** Keycloak session id of the token (`sid`, or `session_state` on older tokens). */
  sid?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
