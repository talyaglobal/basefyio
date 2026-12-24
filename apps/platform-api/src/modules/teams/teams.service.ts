import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { activeTeamOf } from './active-team';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { QuotaService } from '../billing/quota.service';
import { UsageService } from '../billing/usage.service';
import { BillingService } from '../billing/billing.service';
import { ProjectsService } from '../projects/projects.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { getDisplayName } from '../../common/utils/display-name';
import { PlatformMfaService, mfaUnavailable } from '../auth/platform-mfa.service';
import { OrganizationKind } from '@prisma/client';
import {
  ADMIN_DEFAULTS,
  MEMBER_DEFAULTS,
  PERM_KEYS,
  ensureDefaultRolePermissions as seedDefaultRolePermissions,
} from './role-permissions';
import { newPublicId } from '../organizations/public-id';
import { coded, type CodedError } from '../../common/errors/coded';

/** How long an organization invite can be accepted after it was (re)sent. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function inviteExpiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + INVITE_TTL_MS);
}

export function isInviteExpired(createdAt: Date, now = Date.now()): boolean {
  return createdAt.getTime() + INVITE_TTL_MS <= now;
}

function inviteValidSince(now = Date.now()): Date {
  return new Date(now - INVITE_TTL_MS);
}

/** One text whether or not the address has an account, so the answer does not tell (#632). */
const INVITE_ALREADY_PENDING = 'Invite already pending for this email';

/**
 * The answer to a sent invite: the address as typed (trimmed, lower case), never the stored
 * account's spelling, and the same sentence whether or not the address has an account (#632).
 */
export function inviteSentMessage(input: string): { message: string } {
  const email = input.trim().toLowerCase();
  return { message: `Invite sent to ${email}. They can accept it from their dashboard once signed in.` };
}

/**
 * Two simultaneous invites to the same address both find none and both create one; the second
 * hits the unique index. That is the same "already pending" as a sequential repeat: 409, not 500.
 */
function inviteRaceToConflict(refusal: CodedError) {
  return (err: unknown): never => {
    if ((err as { code?: unknown } | null)?.code === 'P2002') throw new ConflictException(refusal);
    throw err;
  };
}

/** Request bodies reach this service as they were sent: a missing or mistyped field is a 400 naming it, not a 500. */
export function teamNameOf(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 2 || name.length > 60) throw new BadRequestException(coded('TEAM_NAME_LENGTH', 'name must be a text of 2 to 60 characters'));
  return name;
}

function idOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new BadRequestException(`${field} is required`);
  return value;
}

/** The two roles an owner hands out. OWNER moves only with a transfer: a second owner could never be removed again. */
function memberRoleOf(value: unknown): 'ADMIN' | 'MEMBER' {
  if (value !== 'ADMIN' && value !== 'MEMBER') {
    throw new BadRequestException('role must be ADMIN or MEMBER; ownership is handed over with transfer-ownership');
  }
  return value;
}

@Injectable()
export class TeamsService {
  private readonly logger = new Logger(TeamsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly quota: QuotaService,
    private readonly usageService: UsageService,
    private readonly billing: BillingService,
    private readonly realtime: RealtimeEventsService,
    private readonly mfa: PlatformMfaService,
    // Looked up when an organization is deleted: this module does not import the projects module.
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  private async teamUserIds(teamId: string): Promise<string[]> {
    const members = await this.prisma.teamMember.findMany({
      where: { teamId },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  /**
   * A further organization for a user who already has a personal one. The
   * personal organization itself is created at sign-up by
   * OrganizationsCoreService, in one place.
   */
  async create(
    name: string,
    userId: string,
    options: { kind?: OrganizationKind; suffixOnCollision?: boolean; paidCheckoutFollows?: boolean } = {},
  ) {
    name = teamNameOf(name);
    // One free organization per person: a user who already owns an organization that is not on a
    // paid plan cannot open another one for free (it would multiply the free allowance). A further
    // organization that goes straight to a paid checkout is allowed; an abandoned checkout leaves
    // that organization on Free, so the next attempt is refused like any other.
    if (!options.paidCheckoutFollows) await this.assertMayCreateFreeOrganization(userId);

    let slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    // A name without a Latin letter or digit leaves nothing.
    if (!slug) slug = `team-${newPublicId().slice(0, 8).toLowerCase()}`;

    const existing = await this.prisma.team.findUnique({ where: { slug } });
    if (existing) {
      // /teams keeps its 409; the organization flow takes a short suffix
      // instead, because two companies may well share a name.
      if (!options.suffixOnCollision) throw new ConflictException(coded('TEAM_NAME_TAKEN', 'Team name already taken'));
      slug = `${slug}-${newPublicId().slice(0, 4)}`;
    }

    const team = await this.prisma.team.create({
      data: {
        name,
        slug,
        publicId: newPublicId(),
        kind: options.kind ?? 'COMPANY',
        organizationMigratedAt: new Date(),
        members: {
          create: { userId, role: 'OWNER' },
        },
      },
    });

    const owner = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    try {
      await this.billing.createFreeSubscription(team.id, owner?.email, name);
    } catch (err) {
      this.logger.error(`Failed to create subscription for new team ${team.id}: ${err}`);
    }

    await this.ensureDefaultRolePermissions(team.id);
    this.logger.log(`Team "${name}" created by ${userId}`);
    return team;
  }

  /** Organizations a user owns that are not on a paid plan (Free, legacy, no subscription). */
  async countOwnedFreeOrganizations(userId: string): Promise<number> {
    return this.prisma.teamMember.count({
      where: {
        userId,
        role: 'OWNER',
        team: {
          accountStatus: 'ACTIVE',
          NOT: { subscription: { is: { plan: { is: { priceMonthly: { gt: 0 } } } } } },
        },
      },
    });
  }

  private async assertMayCreateFreeOrganization(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (user?.role === 'ROOT') return;
    if ((await this.countOwnedFreeOrganizations(userId)) > 0) {
      throw new ForbiddenException({
        code: 'free_organization_limit',
        message:
          'You already have a free organization. Choose a paid plan for a new organization, or keep working in the one you have.',
      });
    }
  }

  async findAllForUser(userId: string) {
    const memberships = await this.prisma.teamMember.findMany({
      where: { userId },
      include: {
        team: {
          include: {
            subscription: { select: { plan: { select: { name: true, displayName: true, priceMonthly: true } } } },
            _count: {
              select: {
                members: true,
                projects: { where: { status: { not: 'DELETED' } } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return memberships.map((m) => ({
      id: m.team.id,
      name: m.team.name,
      slug: m.team.slug,
      isPersonal: !!m.team.personalForUserId,
      role: m.role,
      memberCount: m.team._count.members,
      projectCount: m.team._count.projects,
      requireMfa: m.team.requireMfa,
      // Organization fields, additive: older clients ignore them.
      publicId: m.team.publicId,
      kind: m.team.kind,
      plan: m.team.subscription?.plan
        ? {
            name: m.team.subscription.plan.name,
            displayName: m.team.subscription.plan.displayName,
            // Additive (cents). The dashboard uses it to tell a paid plan from a free one, the same
            // test countOwnedFreeOrganizations applies on the server.
            priceMonthly: m.team.subscription.plan.priceMonthly,
          }
        : null,
    }));
  }

  async setActiveTeam(userId: string, teamId: string) {
    idOf(teamId, 'teamId');
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!membership) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));

    await this.prisma.user.update({
      where: { id: userId },
      data: { activeTeamId: teamId },
    });

    await this.realtime.publish({
      entityType: 'team_member',
      action: 'updated',
      entityId: `${teamId}:${userId}`,
      actorUserId: userId,
      teamId,
      userIds: [userId],
      payload: { kind: 'active_team_changed' },
    });

    return { teamId };
  }

  async getActiveTeamId(userId: string): Promise<string> {
    const teamId = await activeTeamOf(this.prisma, userId);
    if (!teamId) throw new NotFoundException(coded('NO_TEAM_FOUND', 'No team found'));
    return teamId;
  }

  async updateTeamName(teamId: string, userId: string, name: string) {
    await this.assertPermission(teamId, userId, 'canRenameTeam');

    const trimmed = teamNameOf(name);

    const updated = await this.prisma.team.update({
      where: { id: teamId },
      data: { name: trimmed },
    });

    this.logger.log(`Team "${teamId}" renamed to "${trimmed}" by ${userId}`);
    await this.realtime.publish({
      entityType: 'team',
      action: 'updated',
      entityId: teamId,
      actorUserId: userId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { name: trimmed },
    });
    return updated;
  }

  async listMembers(teamId: string, userId: string) {
    await this.assertMember(teamId, userId);

    const members = await this.prisma.teamMember.findMany({
      where: { teamId },
      include: { user: { select: { id: true, email: true, firstName: true, lastName: true, avatarUrl: true } } },
      orderBy: { createdAt: 'asc' },
    });

    return members.map((m) => ({
      id: m.user.id,
      email: m.user.email,
      firstName: m.user.firstName,
      lastName: m.user.lastName,
      // Old uploads embedded the image as a data: URI (~88 KB per member).
      // Lists carry real URLs only; the single profile endpoint still returns the stored value.
      avatarUrl: m.user.avatarUrl?.startsWith('data:') ? null : m.user.avatarUrl,
      role: m.role,
      joinedAt: m.createdAt,
    }));
  }

  /**
   * `locale`: the language the mail should be in when the invited person has none saved. Left out,
   * the inviter's own language is used: they usually share one with the people they invite.
   */
  async sendInvite(teamId: string, ownerUserId: string, usernameOrEmail: string, locale: string | null = null) {
    await this.assertPermission(teamId, ownerUserId, 'canInviteMembers');
    await this.quota.assertCanInviteMember(teamId);

    // Emails are matched without regard to case: an account stored as "Info@x.com" is the
    // same person as "info@x.com", and missing it turned the invite into an email-only one
    // that the signed-in account never saw (#426).
    const targetUser = await this.prisma.user.findFirst({
      where: { email: { equals: usernameOrEmail.trim(), mode: 'insensitive' } },
    });

    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { name: true },
    });

    const inviter = await this.prisma.user.findUnique({
      where: { id: ownerUserId },
      select: { email: true, firstName: true, lastName: true, locale: true },
    });

    if (targetUser) {
      if (targetUser.id === ownerUserId) {
        throw new ForbiddenException(coded('INVITE_YOURSELF', 'Cannot invite yourself'));
      }

      const existingMember = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: targetUser.id } },
      });
      if (existingMember) throw new ConflictException(coded('INVITE_ALREADY_MEMBER', 'User is already a member'));

      const existingInvite = await this.prisma.teamInvite.findUnique({
        where: { teamId_invitedUserId: { teamId, invitedUserId: targetUser.id } },
      });
      if (existingInvite?.status === 'PENDING' && !isInviteExpired(existingInvite.createdAt)) {
        throw new ConflictException(coded('INVITE_ALREADY_PENDING', INVITE_ALREADY_PENDING));
      }

      if (existingInvite) {
        await this.prisma.teamInvite.update({
          where: { id: existingInvite.id },
          data: { status: 'PENDING', invitedById: ownerUserId, createdAt: new Date(), ...(locale ? { locale } : {}) },
        });
      } else {
        await this.prisma.teamInvite
          .create({ data: { teamId, invitedUserId: targetUser.id, invitedById: ownerUserId, locale } })
          .catch(inviteRaceToConflict(coded('INVITE_ALREADY_PENDING', INVITE_ALREADY_PENDING)));
      }

      if (targetUser.email && team && inviter) {
        const inviterDisplay = getDisplayName(inviter);
        const targetDisplay = getDisplayName({ ...targetUser, email: targetUser.email });
        this.email
          .sendTeamInvite(
            targetUser.email,
            targetDisplay,
            inviterDisplay,
            team.name,
            false,
            { userLocale: targetUser.locale, storedLocale: locale ?? existingInvite?.locale ?? inviter.locale },
          )
          .catch(() => {});
      }

      this.logger.log(`Invite sent to "${targetUser.email}" for team ${teamId}`);
      await this.realtime.publish({
        entityType: 'team_invite',
        action: 'invite_sent',
        // Keyed and worded as for an address without an account: the team sees this event too (#632).
        entityId: `${teamId}:${usernameOrEmail.trim().toLowerCase()}`,
        actorUserId: ownerUserId,
        teamId,
        userIds: [targetUser.id, ...(await this.teamUserIds(teamId))],
        payload: { usernameOrEmail: usernameOrEmail.trim().toLowerCase() },
      });
      return inviteSentMessage(usernameOrEmail);
    }

    // Invites go to an email address; nothing else is looked up, so a name that is not one is
    // refused the same way whether or not anyone uses it (#632).
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(usernameOrEmail);
    if (!isEmail) {
      throw new BadRequestException(coded('INVITE_EMAIL_REQUIRED', 'Invites are sent by email address. Enter the email address of the person to invite.'));
    }

    const email = usernameOrEmail.trim().toLowerCase();

    const existingEmailInvite = await this.prisma.teamInvite.findUnique({
      where: { teamId_invitedEmail: { teamId, invitedEmail: email } },
    });
    if (existingEmailInvite?.status === 'PENDING' && !isInviteExpired(existingEmailInvite.createdAt)) {
      throw new ConflictException(coded('INVITE_ALREADY_PENDING', INVITE_ALREADY_PENDING));
    }

    if (existingEmailInvite) {
      await this.prisma.teamInvite.update({
        where: { id: existingEmailInvite.id },
        data: { status: 'PENDING', invitedById: ownerUserId, createdAt: new Date(), ...(locale ? { locale } : {}) },
      });
    } else {
      await this.prisma.teamInvite
        .create({ data: { teamId, invitedEmail: email, invitedById: ownerUserId, locale } })
        .catch(inviteRaceToConflict(coded('INVITE_ALREADY_PENDING', INVITE_ALREADY_PENDING)));
    }

    if (team && inviter) {
      this.email
        .sendTeamInvite(
          email,
          email.split('@')[0],
          getDisplayName(inviter),
          team.name,
          true,
          { storedLocale: locale ?? existingEmailInvite?.locale ?? inviter.locale },
        )
        .catch(() => {});
    }

    this.logger.log(`Invite sent to email "${email}" (not registered) for team ${teamId}`);
    await this.realtime.publish({
      entityType: 'team_invite',
      action: 'invite_sent',
      entityId: `${teamId}:${email}`,
      actorUserId: ownerUserId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { usernameOrEmail: email },
    });
    return inviteSentMessage(email);
  }

  /**
   * The invites addressed to this account: the ones bound to its id, and the email-only ones
   * sent to its own (verified) address that were never linked to it. Nothing else: an invite
   * is never matched by name, by inviter or by any other field (#426).
   */
  private async inviteScopeFor(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    const email = user?.email?.trim().toLowerCase() || null;
    const or: Array<Record<string, unknown>> = [{ invitedUserId: userId }];
    if (email) {
      or.push({ invitedUserId: null, invitedEmail: { equals: email, mode: 'insensitive' } });
    }
    return { email, where: { status: 'PENDING' as const, OR: or } };
  }

  async listPendingInvites(userId: string) {
    const scope = await this.inviteScopeFor(userId);
    const rows = await this.prisma.teamInvite.findMany({
      where: { ...scope.where, createdAt: { gt: inviteValidSince() } },
      include: {
        team: { select: { id: true, name: true, slug: true } },
        invitedUser: { select: { email: true } },
        invitedBy: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // A team the account already belongs to has nothing left to accept.
    const memberships = await this.prisma.teamMember.findMany({
      where: { userId, teamId: { in: rows.map((r) => r.teamId) } },
      select: { teamId: true },
    });
    const memberOf = new Set(memberships.map((m) => m.teamId));
    const invites = rows.filter((r) => !memberOf.has(r.teamId));

    return invites.map((i) => {
      const inviterFullName = [i.invitedBy.firstName, i.invitedBy.lastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      const inviterDisplayName = inviterFullName || i.invitedBy.email.split('@')[0];
      // The address the invite was sent to; never the inviter's address.
      const invitedEmail = i.invitedUser?.email ?? i.invitedEmail ?? scope.email;
      return {
        id: i.id,
        teamId: i.team.id,
        teamName: i.team.name,
        teamSlug: i.team.slug,
        organization: i.team.name,
        invitedBy: inviterDisplayName,
        invitedByFullName: inviterFullName || null,
        invitedByEmail: i.invitedBy.email,
        invitedEmail,
        createdAt: i.createdAt,
        expiresAt: inviteExpiresAt(i.createdAt),
      };
    });
  }

  async listTeamInvites(teamId: string, userId: string) {
    await this.assertMember(teamId, userId);

    const [rows, members] = await Promise.all([
      this.prisma.teamInvite.findMany({
        where: { teamId, status: 'PENDING' },
        include: {
          invitedUser: { select: { id: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.teamMember.findMany({
        where: { teamId },
        select: { userId: true, user: { select: { email: true } } },
      }),
    ]);

    // An email invite stays PENDING when the person signs up another way; once
    // they are a member it is not pending any more, so it is not listed.
    const memberIds = new Set(members.map((m) => m.userId));
    const memberEmails = new Set(members.map((m) => m.user?.email?.toLowerCase()).filter(Boolean));
    const invites = rows.filter(
      (inv) =>
        !(inv.invitedUserId && memberIds.has(inv.invitedUserId)) &&
        !(inv.invitedEmail && memberEmails.has(inv.invitedEmail.toLowerCase())),
    );

    return invites.map((inv) => ({
      ...inv,
      invitedUser: inv.invitedUser ?? {
        id: null,
        email: inv.invitedEmail,
      },
      expiresAt: inviteExpiresAt(inv.createdAt),
      expired: isInviteExpired(inv.createdAt),
    }));
  }

  async acceptInvite(inviteId: string, userId: string) {
    // The server decides who may accept: only the account the invite was sent to (by id, or by
    // its own email for an email-only invite), and only while the invite is still valid.
    const scope = await this.inviteScopeFor(userId);
    const invite = await this.prisma.teamInvite.findFirst({
      where: { id: inviteId, ...scope.where },
    });
    if (!invite) throw new NotFoundException(coded('INVITE_NOT_FOUND', 'Invite not found'));
    if (isInviteExpired(invite.createdAt)) {
      throw new BadRequestException(coded('INVITE_EXPIRED', 'This invite has expired. Ask the organization to send a new one.'));
    }

    const alreadyMember = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: invite.teamId, userId } },
    });
    if (alreadyMember) {
      await this.prisma.teamInvite.update({
        where: { id: inviteId },
        data: { status: 'ACCEPTED', invitedUserId: invite.invitedUserId ?? userId },
      });
      return { message: 'Invite accepted' };
    }

    // The invite stays pending when the organization is full, so it can be accepted once a seat is free.
    await this.quota.assertCanJoinTeam(invite.teamId);

    // The status condition is repeated in the write, so one invite cannot be accepted twice.
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.teamInvite.updateMany({
        where: { id: inviteId, status: 'PENDING' },
        data: { status: 'ACCEPTED', invitedUserId: invite.invitedUserId ?? userId },
      });
      if (count === 0) throw new NotFoundException(coded('INVITE_NOT_FOUND', 'Invite not found'));
      await tx.teamMember.create({
        data: { teamId: invite.teamId, userId, role: 'MEMBER' },
      });
    });

    this.usageService.incrementMemberCount(invite.teamId).catch(() => {});
    await this.realtime.publish({
      entityType: 'team_invite',
      action: 'invite_accepted',
      entityId: inviteId,
      actorUserId: userId,
      teamId: invite.teamId,
      userIds: await this.teamUserIds(invite.teamId),
      payload: { inviteId },
    });

    this.logger.log(`User ${userId} accepted invite to team ${invite.teamId}`);
    return { message: 'Invite accepted' };
  }

  async declineInvite(inviteId: string, userId: string) {
    const scope = await this.inviteScopeFor(userId);
    const invite = await this.prisma.teamInvite.findFirst({
      where: { id: inviteId, ...scope.where },
    });
    if (!invite) throw new NotFoundException(coded('INVITE_NOT_FOUND', 'Invite not found'));

    await this.prisma.teamInvite.update({
      where: { id: inviteId },
      data: { status: 'DECLINED' },
    });
    await this.realtime.publish({
      entityType: 'team_invite',
      action: 'invite_declined',
      entityId: inviteId,
      actorUserId: userId,
      userIds: [userId],
      payload: { inviteId },
    });

    return { message: 'Invite declined' };
  }

  async cancelInvite(teamId: string, inviteId: string, ownerUserId: string) {
    await this.assertPermission(teamId, ownerUserId, 'canInviteMembers');

    const { count } = await this.prisma.teamInvite.deleteMany({
      where: { id: inviteId, teamId, status: 'PENDING' },
    });
    // An id that names no pending invite of this team is a 404, not a quiet success (#632).
    if (count === 0) throw new NotFoundException(coded('INVITE_PENDING_NOT_FOUND', 'Pending invite not found'));
    await this.realtime.publish({
      entityType: 'team_invite',
      action: 'deleted',
      entityId: inviteId,
      actorUserId: ownerUserId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { inviteId },
    });

    return { message: 'Invite cancelled' };
  }

  async reInvite(teamId: string, inviteId: string, ownerUserId: string) {
    await this.assertPermission(teamId, ownerUserId, 'canInviteMembers');

    const invite = await this.prisma.teamInvite.findFirst({
      where: { id: inviteId, teamId, status: 'PENDING' },
      include: {
        invitedUser: { select: { email: true, firstName: true, lastName: true, locale: true } },
      },
    });
    if (!invite) {
      throw new NotFoundException(coded('INVITE_PENDING_NOT_FOUND', 'Pending invite not found'));
    }

    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { name: true },
    });
    const inviter = await this.prisma.user.findUnique({
      where: { id: ownerUserId },
      select: { email: true, firstName: true, lastName: true, locale: true },
    });
    if (!team || !inviter) {
      throw new NotFoundException(coded('INVITE_TEAM_OR_INVITER_NOT_FOUND', 'Team or inviter not found'));
    }

    const targetEmail = invite.invitedUser?.email ?? invite.invitedEmail;
    if (!targetEmail) {
      throw new NotFoundException(coded('INVITE_TARGET_NOT_FOUND', 'Invite target email not found'));
    }
    const targetName = invite.invitedUser
      ? getDisplayName(invite.invitedUser)
      : invite.invitedEmail?.split('@')[0] ?? 'user';
    const isEmailInvite = !invite.invitedUserId;

    // A re-sent invite is valid for a full window again.
    await this.prisma.teamInvite.update({
      where: { id: invite.id },
      data: { createdAt: new Date() },
    });

    this.email
      .sendTeamInvite(targetEmail, targetName, getDisplayName(inviter), team.name, isEmailInvite, {
        userLocale: invite.invitedUser?.locale,
        storedLocale: invite.locale ?? inviter.locale,
      })
      .catch(() => {});

    return { message: `Re-invite email sent to ${targetEmail}` };
  }

  async removeMember(teamId: string, ownerUserId: string, targetUserId: string) {
    const actor = await this.assertPermission(teamId, ownerUserId, 'canRemoveMembers');

    if (targetUserId === ownerUserId) {
      throw new ForbiddenException(coded('MEMBER_REMOVE_SELF_OWNER', 'Cannot remove yourself as owner'));
    }

    // Rank rule: nobody removes an OWNER here (ownership is transferred, not taken), and only
    // an OWNER removes an ADMIN. The canRemoveMembers flag alone let an ADMIN remove the owner.
    const target = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: targetUserId } },
    });
    if (!target) throw new NotFoundException(coded('MEMBER_NOT_FOUND', 'Member not found'));
    if (target.role === 'OWNER') {
      throw new ForbiddenException(coded('MEMBER_REMOVE_OWNER', 'An owner cannot be removed from the team'));
    }
    if (target.role === 'ADMIN' && actor.role !== 'OWNER') {
      throw new ForbiddenException(coded('MEMBER_REMOVE_ADMIN', 'Only the team owner can remove an admin'));
    }

    // The role condition is repeated in the delete, so a promotion between the check and the
    // delete cannot slip through.
    const removable: Array<'ADMIN' | 'MEMBER'> = actor.role === 'OWNER' ? ['ADMIN', 'MEMBER'] : ['MEMBER'];
    const { count } = await this.prisma.teamMember.deleteMany({
      where: { teamId, userId: targetUserId, role: { in: removable } },
    });
    if (count === 0) {
      throw new ForbiddenException(coded('MEMBER_REMOVE_NOT_ALLOWED', 'This member can no longer be removed by you'));
    }

    this.usageService.decrementMemberCount(teamId).catch(() => {});
    const recipients = await this.teamUserIds(teamId);
    await this.realtime.publish({
      entityType: 'team_member',
      action: 'member_removed',
      entityId: `${teamId}:${targetUserId}`,
      actorUserId: ownerUserId,
      teamId,
      userIds: [...recipients, targetUserId],
      payload: { targetUserId },
    });

    return { message: 'Member removed' };
  }

  async leaveTeam(teamId: string, userId: string) {
    const member = await this.assertMember(teamId, userId);
    if (member.role === 'OWNER') {
      throw new ForbiddenException(coded('TEAM_TRANSFER_BEFORE_LEAVING', 'Transfer ownership before leaving this team'));
    }

    // Asked again in the delete: ownership may have been handed over since the check.
    const { count } = await this.prisma.teamMember.deleteMany({ where: { teamId, userId, role: { not: 'OWNER' } } });
    if (count === 0) throw new ForbiddenException(coded('TEAM_TRANSFER_BEFORE_LEAVING', 'Transfer ownership before leaving this team'));
    this.usageService.decrementMemberCount(teamId).catch(() => {});
    await this.realtime.publish({
      entityType: 'team_member',
      action: 'member_removed',
      entityId: `${teamId}:${userId}`,
      actorUserId: userId,
      teamId,
      userIds: [...(await this.teamUserIds(teamId)), userId],
      payload: { targetUserId: userId },
    });

    return { message: 'You left the team' };
  }

  async transferOwnership(teamId: string, currentOwnerId: string, newOwnerId: string) {
    await this.assertOwner(teamId, currentOwnerId);
    idOf(newOwnerId, 'userId');

    if (currentOwnerId === newOwnerId) {
      throw new ForbiddenException(coded('TEAM_ALREADY_OWNER', 'You are already the owner'));
    }

    const targetMember = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: newOwnerId } },
    });
    if (!targetMember) {
      throw new ForbiddenException(coded('TEAM_TARGET_NOT_MEMBER', 'Target user is not a member of this team'));
    }

    // The first write is the claim: of two transfers at the same moment only one still finds an owner to replace.
    await this.prisma.$transaction(async (tx) => {
      const released = await tx.teamMember.updateMany({
        where: { teamId, userId: currentOwnerId, role: 'OWNER' },
        data: { role: 'MEMBER' },
      });
      if (released.count === 0) throw new ForbiddenException(coded('TEAM_OWNER_ONLY', 'Only the team owner can do this'));
      const taken = await tx.teamMember.updateMany({ where: { teamId, userId: newOwnerId }, data: { role: 'OWNER' } });
      if (taken.count === 0) throw new ForbiddenException(coded('TEAM_TARGET_NOT_MEMBER', 'Target user is not a member of this team'));
    });

    this.logger.log(`Team ${teamId}: ownership transferred from ${currentOwnerId} to ${newOwnerId}`);
    await this.realtime.publish({
      entityType: 'team_member',
      action: 'updated',
      entityId: `${teamId}:${newOwnerId}`,
      actorUserId: currentOwnerId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { kind: 'ownership_transferred', fromUserId: currentOwnerId, toUserId: newOwnerId },
    });
    return { message: 'Ownership transferred' };
  }

  async deleteTeam(teamId: string, ownerUserId: string) {
    await this.assertOwner(teamId, ownerUserId);

    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: {
        id: true,
        name: true,
        personalForUserId: true,
      },
    });
    if (!team) {
      throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));
    }
    if (team.personalForUserId) {
      throw new ForbiddenException(coded('PERSONAL_TEAM_NOT_DELETABLE', 'Personal teams cannot be deleted'));
    }
    const activeProjectCount = await this.prisma.project.count({
      where: {
        teamId,
        status: { not: 'DELETED' },
      },
    });

    if (activeProjectCount > 0) {
      throw new ForbiddenException(coded('TEAM_HAS_ACTIVE_PROJECTS', 'Move or delete active projects first to remove this team'));
    }

    // A trashed project on a reserved compute instance is never dropped with the team: only its
    // own purge (final dump first) may remove the instance. It is purged within the trash retention,
    // or at once with a permanent delete from the trash; the team can be deleted after that.
    // Checked before every destructive step, so a refused delete changes nothing.
    const assertNoTrashedCompute = async (db: { project: { count: (args: any) => Promise<number> } }) => {
      const onCompute = await db.project.count({
        where: { teamId, status: 'DELETED', dbHost: { startsWith: 'p-', endsWith: '.svc' } },
      });
      if (onCompute > 0) {
        throw new ConflictException(
          coded('TEAM_TRASH_RESERVED_COMPUTE', 'This team has a project in the trash whose database runs on a compute size reserved for it. ' +
            'Delete that project permanently from the trash (or wait until the trash empties itself) and try again.'),
        );
      }
    };
    await assertNoTrashedCompute(this.prisma);

    // The trash first, each project with its full teardown (database, sign-in realm, roles, Functions
    // data). A project that could not be removed keeps its row and the organization stays, so
    // nothing is left on the server without an owner; the same request can be repeated.
    const trashed = await this.prisma.project.count({ where: { teamId, status: 'DELETED' } });
    if (trashed > 0) {
      const { failed } = await this.projects().purgeTrashOfTeam(teamId, ownerUserId);
      if (failed.length > 0) {
        throw new ConflictException(
          coded('TEAM_TRASH_NOT_EMPTIED', `Could not empty the trash of this organization yet (${failed.join(', ')}). Try again in a few minutes.`, { projects: failed.join(', ') }),
        );
      }
    }

    // The payment processor before the rows: they hold the only record of what to cancel.
    await this.billing.endProcessorSubscription(teamId);

    await this.prisma.$transaction(async (tx) => {
      // Any row left stops the delete: a project created or moved to the trash meanwhile is not dropped unseen.
      const remainingProjects = await tx.project.count({ where: { teamId } });
      if (remainingProjects > 0) {
        throw new ForbiddenException(coded('TEAM_HAS_ACTIVE_PROJECTS', 'Move or delete active projects first to remove this team'));
      }

      await tx.user.updateMany({
        where: { activeTeamId: teamId },
        data: { activeTeamId: null },
      });
      await tx.team.delete({
        where: { id: teamId },
      });
    });

    return { id: team.id, name: team.name, deleted: true as const };
  }

  private projects(): ProjectsService {
    if (!this.moduleRef) throw new Error('TeamsService needs the module reference to empty the trash');
    return this.moduleRef.get(ProjectsService, { strict: false });
  }

  async linkEmailInvitesToUser(email: string, userId: string): Promise<number> {
    const pending = await this.prisma.teamInvite.findMany({
      where: { invitedEmail: email.toLowerCase(), status: 'PENDING', invitedUserId: null },
    });

    if (pending.length === 0) return 0;

    await this.prisma.teamInvite.updateMany({
      where: {
        id: { in: pending.map((i) => i.id) },
      },
      data: { invitedUserId: userId },
    });

    this.logger.log(`Linked ${pending.length} email invite(s) to user ${userId} (${email})`);
    return pending.length;
  }

  async assertMember(teamId: string, userId: string) {
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    return m;
  }

  private async assertOwner(teamId: string, userId: string) {
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m || m.role !== 'OWNER') {
      throw new ForbiddenException(coded('TEAM_OWNER_ONLY', 'Only the team owner can do this'));
    }
  }

  async assertOwnerOrAdmin(teamId: string, userId: string) {
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m || (m.role !== 'OWNER' && m.role !== 'ADMIN')) {
      throw new ForbiddenException(coded('TEAM_ADMIN_ONLY', 'Only team owners and admins can do this'));
    }
    return m;
  }

  /**
   * Check if the user has a specific permission in this team.
   * OWNER always has all permissions. For ADMIN/MEMBER, check the
   * per-team TeamRolePermission record.
   */
  async assertPermission(
    teamId: string,
    userId: string,
    permission: typeof TeamsService.PERM_KEYS[number],
  ) {
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    if (m.role === 'OWNER') return m;

    const perms = await this.prisma.teamRolePermission.findUnique({
      where: { teamId_role: { teamId, role: m.role } },
    });
    // When a team has no explicit permission row for this role, fall back to the
    // same role defaults the UI displays. Otherwise an Admin in a team that
    // predates the permission rows (or never had them seeded) was denied actions
    // — e.g. inviting members — that the Role Permissions table showed as allowed.
    const effective: Record<string, boolean> = perms
      ? (perms as unknown as Record<string, boolean>)
      : m.role === 'ADMIN'
        ? TeamsService.ADMIN_DEFAULTS
        : TeamsService.MEMBER_DEFAULTS;
    if (!effective[permission]) {
      throw new ForbiddenException(coded('ACTION_PERMISSION', 'You do not have permission to perform this action'));
    }
    return m;
  }

  // ── Role permissions CRUD (OWNER only) ──

  // The flags and their defaults live in ./role-permissions, shared with the
  // organization bootstrap and the backfill script.
  private static PERM_KEYS = PERM_KEYS;
  private static ADMIN_DEFAULTS: Record<string, boolean> = ADMIN_DEFAULTS;
  private static MEMBER_DEFAULTS: Record<string, boolean> = MEMBER_DEFAULTS;

  private pickPerms(row: Record<string, unknown>) {
    const result: Record<string, boolean> = {};
    for (const key of TeamsService.PERM_KEYS) {
      result[key] = row[key] === true;
    }
    return result;
  }

  async getRolePermissions(teamId: string, userId: string) {
    await this.assertMember(teamId, userId);
    const perms = await this.prisma.teamRolePermission.findMany({
      where: { teamId },
      orderBy: { role: 'asc' },
    });
    const result: Record<string, Record<string, boolean>> = {};
    for (const role of ['ADMIN', 'MEMBER'] as const) {
      const existing = perms.find((p) => p.role === role);
      result[role] = existing
        ? this.pickPerms(existing as unknown as Record<string, unknown>)
        : (role === 'ADMIN' ? { ...TeamsService.ADMIN_DEFAULTS } : { ...TeamsService.MEMBER_DEFAULTS });
    }
    return result;
  }

  async updateRolePermissions(
    teamId: string,
    ownerUserId: string,
    role: 'ADMIN' | 'MEMBER',
    permissions: Record<string, boolean>,
  ) {
    await this.assertOwner(teamId, ownerUserId);
    memberRoleOf(role);
    if (!permissions || typeof permissions !== 'object') throw new BadRequestException('Send the permissions to change as a JSON object');
    const defaults = role === 'ADMIN' ? TeamsService.ADMIN_DEFAULTS : TeamsService.MEMBER_DEFAULTS;
    const safePerms: Record<string, boolean> = {};
    for (const key of TeamsService.PERM_KEYS) {
      if (!(key in permissions)) continue;
      if (typeof permissions[key] !== 'boolean') throw new BadRequestException(`${key} must be true or false`);
      safePerms[key] = permissions[key];
    }
    const updated = await this.prisma.teamRolePermission.upsert({
      where: { teamId_role: { teamId, role } },
      update: safePerms,
      create: { teamId, role, ...defaults, ...safePerms },
    });
    this.logger.log(`Team ${teamId}: ${role} permissions updated by ${ownerUserId}`);
    return this.pickPerms(updated as unknown as Record<string, unknown>);
  }

  /** Ensure default permission rows exist for a team (called on team create). */
  async ensureDefaultRolePermissions(teamId: string) {
    await seedDefaultRolePermissions(this.prisma, teamId);
  }

  async updateMemberRole(
    teamId: string,
    ownerUserId: string,
    targetUserId: string,
    newRole: 'ADMIN' | 'MEMBER',
  ) {
    await this.assertOwner(teamId, ownerUserId);
    memberRoleOf(newRole);

    if (targetUserId === ownerUserId) {
      throw new ForbiddenException(coded('MEMBER_ROLE_SELF', 'Cannot change your own role'));
    }

    const target = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId: targetUserId } },
    });
    if (!target) {
      throw new NotFoundException(coded('MEMBER_NOT_FOUND', 'Member not found'));
    }
    if (target.role === 'OWNER') {
      throw new ForbiddenException(coded('MEMBER_ROLE_OWNER', 'Cannot change the role of an owner'));
    }

    const { count } = await this.prisma.teamMember.updateMany({
      where: { teamId, userId: targetUserId, role: { not: 'OWNER' } },
      data: { role: newRole },
    });
    if (count === 0) throw new ConflictException(coded('MEMBER_CHANGED', 'This member changed at the same moment. Reload and try again.'));

    this.logger.log(`Team ${teamId}: ${targetUserId} role changed to ${newRole} by ${ownerUserId}`);
    await this.realtime.publish({
      entityType: 'team_member',
      action: 'updated',
      entityId: `${teamId}:${targetUserId}`,
      actorUserId: ownerUserId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { kind: 'role_changed', targetUserId, newRole },
    });

    return { message: `Member role updated to ${newRole}` };
  }

  // ── Security: two-factor policy ──

  /** The team's two-factor policy and each member's enrolment, as of their last sign-in. */
  async getSecurity(teamId: string, userId: string) {
    await this.assertOwnerOrAdmin(teamId, userId);
    const [team, members, available] = await Promise.all([
      this.prisma.team.findUnique({
        where: { id: teamId },
        select: { requireMfa: true, requireMfaUpdatedAt: true },
      }),
      this.prisma.teamMember.findMany({
        where: { teamId },
        select: {
          role: true,
          user: { select: { id: true, email: true, firstName: true, lastName: true, mfaEnrolledAt: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.mfa.isAvailable(),
    ]);
    if (!team) throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));
    return {
      requireMfa: team.requireMfa,
      requireMfaUpdatedAt: team.requireMfaUpdatedAt,
      available,
      members: members.map((m) => ({
        userId: m.user.id,
        email: m.user.email,
        name: getDisplayName(m.user),
        role: m.role,
        mfaEnabled: m.user.mfaEnrolledAt != null,
      })),
    };
  }

  /**
   * Owner only. Enabling requires the owner to have an authenticator first —
   * otherwise they lock the team behind a factor nobody has — and a sign-in
   * flow that actually checks codes. Members are asked to enrol at their next
   * sign-in; live sessions are untouched. Disabling releases any member who
   * was marked for setup and is not required by another team.
   */
  async setRequireMfa(teamId: string, ownerUserId: string, enabled: boolean) {
    await this.assertOwner(teamId, ownerUserId);
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { requireMfa: true },
    });
    if (!team) throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));

    if (enabled) {
      // Owner decision (2026-11-23): two-factor authentication is optional and
      // each user decides; an organization cannot require it. Turning an old
      // requirement off still works.
      throw new BadRequestException({
        code: 'MFA_OPTIONAL',
        message: 'Two-factor authentication is optional: each member can turn it on for their own account. Organizations cannot require it.',
      });
    }

    const updated = await this.prisma.team.update({
      where: { id: teamId },
      data: { requireMfa: enabled, requireMfaUpdatedAt: new Date() },
      select: { id: true, requireMfa: true, requireMfaUpdatedAt: true },
    });

    if (!enabled && team.requireMfa) {
      const members = await this.prisma.teamMember.findMany({ where: { teamId }, select: { userId: true } });
      for (const m of members) {
        if (await this.mfa.requiredElsewhere(m.userId, teamId)) continue;
        await this.mfa.releasePendingSetup(m.userId);
      }
    }

    this.logger.log(`Team "${teamId}" two-factor requirement ${enabled ? 'enabled' : 'disabled'} by ${ownerUserId}`);
    await this.realtime.publish({
      entityType: 'team',
      action: 'updated',
      entityId: teamId,
      actorUserId: ownerUserId,
      teamId,
      userIds: await this.teamUserIds(teamId),
      payload: { requireMfa: enabled },
    });
    return updated;
  }
}
