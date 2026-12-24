import { BadRequestException } from '@nestjs/common';
import { coded } from '../../../common/errors/coded';

/**
 * Body of `POST /api/teams/:id/invites`. The route takes `{ usernameOrEmail }`; a body with
 * `email` instead (what an API caller tends to send) reached the service as `undefined` and
 * answered 500 (#562). `email` is now accepted as the same field, and anything else is a 400
 * naming the problem.
 *
 * An accepted invite always joins as MEMBER (the team's roles are OWNER, ADMIN and MEMBER), so
 * `role` may only say MEMBER; an Owner changes the role after the invite is accepted.
 * `locale`, the language of the mail, is checked by `optionalLocale`.
 */
const ALLOWED = ['usernameOrEmail', 'email', 'role', 'locale'];

export function parseSendInviteBody(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Request body must be a JSON object: { "usernameOrEmail": "<email>" }');
  }
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).filter((k) => !ALLOWED.includes(k));
  if (unknown.length) {
    throw new BadRequestException(
      `Unknown field${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => `"${k}"`).join(', ')}; send { "usernameOrEmail": "<email>" }`,
    );
  }

  if (b.role !== undefined) {
    if (typeof b.role !== 'string' || !['OWNER', 'ADMIN', 'MEMBER'].includes(b.role.toUpperCase())) {
      throw new BadRequestException('Field "role" must be MEMBER (team roles are OWNER, ADMIN and MEMBER)');
    }
    if (b.role.toUpperCase() !== 'MEMBER') {
      throw new BadRequestException(
        'Invites always join as MEMBER; change the role after the invite is accepted (PATCH /api/teams/:id/members/:userId/role)',
      );
    }
  }

  const given = [b.usernameOrEmail, b.email].filter((v) => v !== undefined && v !== null);
  if (!given.length) throw new BadRequestException('Field "usernameOrEmail" (the address to invite) is required');
  if (given.length > 1 && given[0] !== given[1]) {
    throw new BadRequestException('Send either "usernameOrEmail" or "email", not two different addresses');
  }
  const value = given[0];
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException('Field "usernameOrEmail" must be a non-empty string');
  }
  if (value.length > 320) throw new BadRequestException(coded('INVITE_ADDRESS_TOO_LONG', 'Field "usernameOrEmail" is too long (320 characters at most)'));
  return value.trim();
}
