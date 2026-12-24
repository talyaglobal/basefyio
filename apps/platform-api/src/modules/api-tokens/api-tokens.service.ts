import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ALL_SCOPES } from './api-tokens.constants';
import { generateToken, hashToken } from './platform-token.util';
import { coded } from '../../common/errors/coded';

export interface CreateTokenInput {
  name: string;
  scopes: string[];
  teamId?: string;
  expiresAt?: string; // ISO
}

export interface VerifiedToken {
  id: string;
  userId: string;
  teamId: string | null;
  scopes: string[];
}

@Injectable()
export class ApiTokensService {
  private readonly logger = new Logger(ApiTokensService.name);

  constructor(private readonly prisma: PrismaService) {}

  private validate(input: CreateTokenInput): { scopes: string[]; expiresAt: Date | null } {
    if (typeof input?.name !== 'string' || !input.name.trim()) throw new BadRequestException(coded('TOKEN_NAME_REQUIRED', 'name is required'));
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new BadRequestException(coded('TOKEN_SCOPE_REQUIRED', 'at least one scope is required'));
    }
    const scopes = [...new Set(input.scopes)];
    for (const s of scopes) {
      if (!ALL_SCOPES.has(s)) throw new BadRequestException(coded('TOKEN_SCOPE_UNKNOWN', `unknown scope: ${s}`, { scope: s }));
    }
    let expiresAt: Date | null = null;
    if (input.expiresAt) {
      const d = new Date(input.expiresAt);
      if (isNaN(d.getTime())) throw new BadRequestException(coded('TOKEN_EXPIRY_INVALID', 'invalid expiresAt'));
      if (d.getTime() <= Date.now()) throw new BadRequestException(coded('TOKEN_EXPIRY_IN_PAST', 'expiresAt must be in the future'));
      expiresAt = d;
    }
    return { scopes, expiresAt };
  }

  private async assertTeam(userId: string, teamId?: string) {
    if (!teamId) return;
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { id: true },
    });
    if (!m) throw new ForbiddenException(coded('TOKEN_TEAM_NOT_MEMBER', 'You are not a member of that team'));
  }

  /** Create a token. The raw secret is returned ONCE and never stored. */
  async create(userId: string, input: CreateTokenInput) {
    const { scopes, expiresAt } = this.validate(input);
    await this.assertTeam(userId, input.teamId);
    const { token, hash, prefix } = generateToken();
    const row = await this.prisma.platformApiToken.create({
      data: {
        userId,
        teamId: input.teamId ?? null,
        name: input.name.trim(),
        tokenPrefix: prefix,
        tokenHash: hash,
        scopes,
        expiresAt,
        createdBy: userId,
      },
      select: this.publicSelect,
    });
    return { ...row, token }; // token shown once
  }

  private readonly publicSelect = {
    id: true,
    name: true,
    tokenPrefix: true,
    scopes: true,
    teamId: true,
    status: true,
    expiresAt: true,
    lastUsedAt: true,
    createdAt: true,
  } as const;

  async list(userId: string) {
    return this.prisma.platformApiToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: this.publicSelect,
    });
  }

  private async own(userId: string, id: string): Promise<{ id: string; status: string }> {
    const t = await this.prisma.platformApiToken.findFirst({ where: { id, userId }, select: { id: true, status: true } });
    if (!t) throw new NotFoundException(coded('TOKEN_NOT_FOUND', 'Token not found'));
    return t;
  }

  /** Revocation is final: a revoked token is never edited or given a new secret again. */
  private async ownActive(userId: string, id: string) {
    const t = await this.own(userId, id);
    if (t.status !== 'active') {
      throw new ConflictException(coded('TOKEN_REVOKED', 'This token is revoked. Revocation is permanent; create a new token instead.'));
    }
    return t;
  }

  /** Update a token's name / scopes / expiry (never the secret). */
  async update(
    userId: string,
    id: string,
    input: { name?: string; scopes?: string[]; expiresAt?: string | null },
  ) {
    await this.ownActive(userId, id);
    const data: { name?: string; scopes?: string[]; expiresAt?: Date | null } = {};

    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim()) throw new BadRequestException(coded('TOKEN_NAME_REQUIRED', 'name is required'));
      data.name = input.name.trim();
    }
    if (input.scopes !== undefined) {
      if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
        throw new BadRequestException(coded('TOKEN_SCOPE_REQUIRED', 'at least one scope is required'));
      }
      const scopes = [...new Set(input.scopes)];
      for (const s of scopes) {
        if (!ALL_SCOPES.has(s)) throw new BadRequestException(coded('TOKEN_SCOPE_UNKNOWN', `unknown scope: ${s}`, { scope: s }));
      }
      data.scopes = scopes;
    }
    if (input.expiresAt !== undefined) {
      if (input.expiresAt === null || input.expiresAt === '') {
        data.expiresAt = null;
      } else {
        const d = new Date(input.expiresAt);
        if (isNaN(d.getTime())) throw new BadRequestException(coded('TOKEN_EXPIRY_INVALID', 'invalid expiresAt'));
        if (d.getTime() <= Date.now()) throw new BadRequestException(coded('TOKEN_EXPIRY_IN_PAST', 'expiresAt must be in the future'));
        data.expiresAt = d;
      }
    }

    return this.prisma.platformApiToken.update({
      where: { id },
      data,
      select: this.publicSelect,
    });
  }

  /**
   * Revoke an active token. A token that is already revoked is removed from the list for good:
   * it can never be used again either way, so keeping it only clutters the list.
   */
  async revoke(userId: string, id: string): Promise<{ revoked: true } | { removed: true }> {
    const t = await this.own(userId, id);
    if (t.status !== 'active') {
      await this.prisma.platformApiToken.delete({ where: { id } });
      return { removed: true };
    }
    await this.prisma.platformApiToken.update({ where: { id }, data: { status: 'revoked' } });
    return { revoked: true };
  }

  /** Regenerate the secret (invalidates the old one). */
  async roll(userId: string, id: string) {
    // Rolling used to set the status back to active, so a revoked token came back to life.
    await this.ownActive(userId, id);
    const { token, hash, prefix } = generateToken();
    const row = await this.prisma.platformApiToken.update({
      // Revoked in the meantime: nothing matches, and the token stays revoked.
      where: { id, status: 'active' },
      data: { tokenHash: hash, tokenPrefix: prefix, lastUsedAt: null },
      select: this.publicSelect,
    });
    return { ...row, token };
  }

  /** A read that fails says nothing about the token: 503 (try again), never "invalid token". */
  private async readForVerify<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (err: any) {
      this.logger.warn(`API token could not be checked: ${err?.message ?? err}`);
      throw new ServiceUnavailableException('The API token could not be checked right now. Try again in a moment.');
    }
  }

  /**
   * Verify a raw token; returns the owner + scopes, or throws: a ServiceUnavailableException when
   * it could not be checked, any other error when it is not valid. Bumps lastUsedAt.
   */
  async verify(rawToken: string): Promise<VerifiedToken> {
    const hash = hashToken(rawToken);
    const t = await this.readForVerify(() =>
      this.prisma.platformApiToken.findUnique({
        where: { tokenHash: hash },
        select: { id: true, userId: true, teamId: true, scopes: true, status: true, expiresAt: true, lastUsedAt: true },
      }),
    );
    if (!t || t.status !== 'active') throw new Error('invalid token');
    if (t.expiresAt && t.expiresAt.getTime() <= Date.now()) throw new Error('expired token');
    // The owner's account must still exist and be active: a token outlives neither a deleted
    // account nor a ROOT deactivation. Fails closed: no users row, no access.
    const owner = await this.readForVerify(() =>
      this.prisma.user.findUnique({ where: { id: t.userId }, select: { disabledAt: true } }),
    );
    if (!owner) throw new Error('token owner not found');
    if (owner.disabledAt) throw new Error('token owner deactivated');
    // Throttle lastUsedAt writes to at most once per minute.
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000) {
      this.prisma.platformApiToken
        .update({ where: { id: t.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    return { id: t.id, userId: t.userId, teamId: t.teamId, scopes: t.scopes };
  }

  /** The owner's account email, so handlers that read `user.email` see the same value as for a session. */
  async ownerEmail(userId: string): Promise<string> {
    try {
      const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
      return u?.email ?? '';
    } catch {
      return '';
    }
  }

  /**
   * Team confinement for a token created for one team: every project and team the request names
   * must belong to that team. A project that does not exist is left to the handler (404). Tokens
   * without a team restriction are bounded by the owner's own memberships, checked by the handlers.
   */
  async assertWithinTeam(
    token: { teamId: string | null },
    target: { projectIds: string[]; teamIds: string[] },
  ): Promise<void> {
    if (!token.teamId) return;
    const refuse = () => {
      throw new ForbiddenException('This API token is limited to another team.');
    };
    if (target.teamIds.some((t) => t !== token.teamId)) refuse();
    const ids = [...new Set(target.projectIds)];
    if (ids.length === 0) return;
    const projects = await this.prisma.project.findMany({
      where: { id: { in: ids } },
      select: { id: true, teamId: true },
    });
    if (projects.some((p) => p.teamId !== token.teamId)) refuse();
  }
}
