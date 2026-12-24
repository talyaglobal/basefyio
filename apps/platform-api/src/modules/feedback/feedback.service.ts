import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { StorageService } from '../storage/storage.service';
import { FeedbackStatus, FeedbackType, UserRole } from '@prisma/client';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { FeedbackNotifierService } from './feedback-notifier.service';
import { escapeLike } from '../../common/utils/escape-like';
import { coded } from '../../common/errors/coded';

export interface FeedbackAttachmentRef {
  url: string;
  mimeType: string;
  kind: 'image' | 'video';
}

interface CreateFeedbackDto {
  userId: string;
  email: string;
  url: string;
  title: string;
  description?: string;
  type?: FeedbackType;
  attachments?: FeedbackAttachmentRef[];
  appVersion?: string;
}

export interface FeedbackPageQuery {
  limit: number;
  cursor?: string;
  status?: FeedbackStatus;
  type?: 'ISSUE' | 'IDEA';
  q?: string;
  includeDeleted?: boolean;
  withComments?: boolean;
}

interface UpdateFeedbackDto {
  title?: string;
  description?: string;
}

// Recipients for new-feedback notifications. Configurable via env (comma-separated);
// defaults to the public support inbox so no personal addresses live in source.
const NOTIFY_EMAILS = (process.env.FEEDBACK_NOTIFY_EMAILS || 'support@talyasmart.com')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly storageService: StorageService,
    private readonly realtime: RealtimeEventsService,
    private readonly notifier: FeedbackNotifierService,
  ) {}

  // `quiet`: the reporter gets one coalesced notice from FeedbackNotifierService for other
  // people's actions, so they are left out here unless they are the actor (their other tabs).
  private async recipientUserIdsForFeedback(feedbackOwnerId: string, actorUserId: string, quiet = false) {
    const roots = await this.prisma.user.findMany({
      where: { role: UserRole.ROOT, id: { not: feedbackOwnerId } },
      select: { id: true },
    });
    return [...(quiet && actorUserId !== feedbackOwnerId ? [] : [feedbackOwnerId]), ...roots.map((r) => r.id)];
  }

  /**
   * Look up "First Last" (or email fallback) for a user id. Embedded in
   * Realtime payloads so the subscriber can attribute the event without a
   * follow-up HTTP round-trip — that round-trip is what the legacy polling
   * loop in notifications-context.tsx used to do via /feedback/:id/history.
   * Returns null if the user can't be resolved; the subscriber falls back to
   * "Someone" in that case.
   */
  private async resolveActorName(userId: string | undefined): Promise<string | null> {
    if (!userId) return null;
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true, email: true },
    });
    if (!u) return null;
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
    return name || u.email || null;
  }

  async uploadAttachment(userId: string, buffer: Buffer, mimetype: string) {
    return this.storageService.uploadFeedbackAttachment(
      userId,
      buffer,
      mimetype,
    );
  }

  private async appendEvent(params: {
    feedbackId: string;
    userId: string;
    action: string;
    detail?: string;
    metadata?: Prisma.InputJsonValue;
  }) {
    await this.prisma.feedbackEvent.create({
      data: {
        feedbackId: params.feedbackId,
        userId: params.userId,
        action: params.action,
        detail: params.detail,
        metadata: params.metadata,
      },
    });
  }

  async create(dto: CreateFeedbackDto) {
    const attachmentsJson: Prisma.InputJsonValue | undefined =
      dto.attachments && dto.attachments.length > 0
        ? (dto.attachments as unknown as Prisma.InputJsonValue)
        : undefined;

    // Resolve sender identity from the DB record rather than trusting the
    // JWT to carry `email`. Some Keycloak realm configs omit the email claim
    // from the access token, which previously produced "FROM ()" in the
    // notification email and empty actor info in the Realtime payload.
    const senderRecord = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { firstName: true, lastName: true, email: true },
    });
    const senderEmail = senderRecord?.email || dto.email || '';
    const senderName =
      [senderRecord?.firstName, senderRecord?.lastName].filter(Boolean).join(' ').trim() ||
      (senderEmail ? senderEmail.split('@')[0] : 'Anonymous');

    const feedback = await this.prisma.feedback.create({
      data: {
        userId: dto.userId,
        email: senderEmail,
        url: dto.url,
        title: dto.title,
        description: dto.description || null,
        type: dto.type || FeedbackType.GENERAL,
        attachments: attachmentsJson,
        appVersion: dto.appVersion || null,
      },
    });
    await this.appendEvent({
      feedbackId: feedback.id,
      userId: dto.userId,
      action: 'FEEDBACK_CREATED',
      detail: dto.title,
    });

    this.logger.log(
      `Feedback created: "${dto.title}" by ${senderEmail || dto.userId} (${feedback.id})`,
    );

    // Notify all ROOT admins via Realtime — they're the ones who triage new
    // feedback, and waiting for an email round-trip means the bell stays
    // silent until the next inbox refresh. Recipients exclude the creator
    // (own-action skip happens at the subscriber too, but we may as well
    // not waste their bandwidth).
    const roots = await this.prisma.user.findMany({
      where: { role: UserRole.ROOT, id: { not: dto.userId } },
      select: { id: true },
    });
    // Creator is included so their other open tabs refresh the list; the
    // notification bell skips own-actor events client-side, so this does not
    // produce a self-toast.
    await this.realtime.publish({
      entityType: 'feedback',
      action: 'created',
      entityId: feedback.id,
      actorUserId: dto.userId,
      userIds: [dto.userId, ...roots.map((r) => r.id)],
      payload: {
        title: feedback.title,
        type: feedback.type,
        actorName: senderName,
        actorEmail: senderEmail || null,
      },
    });

    for (const to of NOTIFY_EMAILS) {
      this.emailService.sendFeedbackNotification(to, {
        displayName: senderName,
        email: senderEmail,
        url: dto.url,
        title: dto.title,
        description: dto.description,
        type: feedback.type,
        attachments: dto.attachments,
        createdAt: feedback.createdAt.toLocaleString('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
      }).catch((err) => {
        this.logger.error(`Failed to send feedback email to ${to}: ${err.message}`);
      });
    }

    return feedback;
  }

  async findAll(includeDeleted = false) {
    return this.prisma.feedback.findMany({
      where: includeDeleted ? {} : { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        comments: {
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { email: true } } },
        },
        // The stored email can be empty (older rows, tokens without an email claim); the UI falls back to the account.
        user: { select: { email: true, firstName: true, lastName: true } },
      },
    });
  }

  private async getUserRole(userId: string): Promise<UserRole | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    return user?.role ?? null;
  }

  private async assertCanAccessFeedback(userId: string, feedbackId: string) {
    const feedback = await this.prisma.feedback.findUnique({
      where: { id: feedbackId },
    });
    if (!feedback) throw new NotFoundException(coded('FEEDBACK_NOT_FOUND', 'Feedback not found'));
    const role = await this.getUserRole(userId);
    const isRoot = role === UserRole.ROOT;
    const isOwner = feedback.userId === userId;
    if (feedback.deletedAt && !isRoot) {
      throw new NotFoundException(coded('FEEDBACK_NOT_FOUND', 'Feedback not found'));
    }
    if (!isRoot && !isOwner) {
      throw new ForbiddenException(coded('FEEDBACK_NOT_YOURS', 'You can only access your own feedback'));
    }
    return { feedback, isRoot, isOwner };
  }

  async findAllForUser(userId: string) {
    const role = await this.getUserRole(userId);
    if (role === UserRole.ROOT) {
      return this.findAll(true);
    }
    return this.prisma.feedback.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        comments: {
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { email: true } } },
        },
      },
    });
  }

  /**
   * One page of the list (#378). The unpaged list returns every report with every
   * comment, which took ~4 s for a root account. This returns `limit` rows (comments
   * only for those rows, or none with `withComments: false`, always a `commentCount`),
   * a cursor for the next page, and the filter counters the dashboard shows.
   * Filters mirror the dashboard: status, ISSUE (anything but FEATURE) or IDEA
   * (FEATURE), a text search and, for root only, deleted rows.
   */
  async findPageForUser(userId: string, query: FeedbackPageQuery) {
    const role = await this.getUserRole(userId);
    const isRoot = role === UserRole.ROOT;
    const limit = Math.min(Math.max(Math.trunc(query.limit) || 25, 1), 100);
    const withComments = query.withComments !== false;

    const scope: Prisma.FeedbackWhereInput = isRoot ? {} : { userId };
    const q = escapeLike((query.q ?? '').trim().slice(0, 200));
    const search: Prisma.FeedbackWhereInput = q
      ? {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { url: { contains: q, mode: 'insensitive' } },
            { user: { email: { contains: q, mode: 'insensitive' } } },
            { user: { firstName: { contains: q, mode: 'insensitive' } } },
            { user: { lastName: { contains: q, mode: 'insensitive' } } },
          ],
        }
      : {};
    const typeWhere: Prisma.FeedbackWhereInput =
      query.type === 'IDEA'
        ? { type: FeedbackType.FEATURE }
        : query.type === 'ISSUE'
          ? { type: { not: FeedbackType.FEATURE } }
          : {};
    const statusWhere: Prisma.FeedbackWhereInput = query.status ? { status: query.status } : {};
    const live: Prisma.FeedbackWhereInput = { deletedAt: null };
    const includeDeleted = isRoot && query.includeDeleted === true;

    const where: Prisma.FeedbackWhereInput = {
      AND: [scope, includeDeleted ? {} : live, statusWhere, typeWhere, search],
    };

    const rows = await this.prisma.feedback.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      include: {
        ...(withComments
          ? {
              comments: {
                orderBy: { createdAt: 'asc' as const },
                include: { user: { select: { email: true } } },
              },
            }
          : {}),
        _count: { select: { comments: true } },
        ...(isRoot ? { user: { select: { email: true, firstName: true, lastName: true } } } : {}),
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    // Who wrote the newest comment of each row: the sidebar badge counts AWAITING_REPLY items
    // whose newest comment is not the reporter's ("the ball is on you"), also on pages without comments.
    const lastByFeedback = new Map<string, string>();
    const withAnyComment = page.filter((r) => r._count.comments > 0).map((r) => r.id);
    if (withAnyComment.length > 0) {
      const last = await this.prisma.feedbackComment.findMany({
        where: { feedbackId: { in: withAnyComment } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        distinct: ['feedbackId'],
        select: { feedbackId: true, userId: true },
      });
      for (const c of last) lastByFeedback.set(c.feedbackId, c.userId);
    }
    const items = page.map(({ _count, ...rest }) => ({
      ...rest,
      commentCount: _count.comments,
      lastCommentByUserId: lastByFeedback.get(rest.id) ?? null,
    }));

    // Counters follow the search and the other filter, so a button shows what a click will list.
    const [byStatus, byType, deleted, total] = await Promise.all([
      this.prisma.feedback.groupBy({
        by: ['status'],
        where: { AND: [scope, live, typeWhere, search] },
        _count: { _all: true },
      }),
      this.prisma.feedback.groupBy({
        by: ['type'],
        where: { AND: [scope, live, statusWhere, search] },
        _count: { _all: true },
      }),
      isRoot ? this.prisma.feedback.count({ where: { AND: [scope, { deletedAt: { not: null } }] } }) : 0,
      this.prisma.feedback.count({ where: { AND: [scope, live] } }),
    ]);
    const status: Record<string, number> = {};
    for (const g of byStatus) status[g.status] = g._count._all;
    let issue = 0;
    let idea = 0;
    for (const g of byType) {
      if (g.type === FeedbackType.FEATURE) idea += g._count._all;
      else issue += g._count._all;
    }

    return {
      items,
      nextCursor: hasMore ? page[page.length - 1].id : null,
      counts: { status, issue, idea, deleted, total },
    };
  }

  async updateStatus(userId: string, id: string, status: FeedbackStatus) {
    const { isRoot, feedback } = await this.assertCanAccessFeedback(userId, id);
    if (feedback.deletedAt) {
      throw new BadRequestException(coded('FEEDBACK_DELETED', 'A deleted feedback cannot be changed'));
    }
    if (!isRoot) {
      const canMarkDone = status === FeedbackStatus.DONE;
      const canCloseAfterDone =
        status === FeedbackStatus.CLOSED && feedback.status === FeedbackStatus.DONE;
      if (!canMarkDone && !canCloseAfterDone) {
        throw new ForbiddenException(
          coded('FEEDBACK_STATUS_NOT_ALLOWED', 'You can mark your own feedback as done, and close it once it is done. Only the basefyio team can set another status.'),
        );
      }
    }

    return this.applyStatus(userId, feedback, status);
  }

  /** Writes a status change and its audit event, realtime push and reporter notice (manual or automatic). */
  private async applyStatus(
    userId: string,
    feedback: { id: string; userId: string; status: FeedbackStatus; doneAt: Date | null },
    status: FeedbackStatus,
  ) {
    const id = feedback.id;
    const updated = await this.prisma.feedback.update({
      where: { id },
      data: {
        status,
        doneAt: status === FeedbackStatus.DONE ? (feedback.doneAt ?? new Date()) : null,
      },
    });
    await this.appendEvent({
      feedbackId: id,
      userId,
      action: 'STATUS_CHANGED',
      detail: `${feedback.status} -> ${status}`,
      metadata: { from: feedback.status, to: status } as unknown as Prisma.InputJsonValue,
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId, true);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback',
      action: 'status_changed',
      entityId: id,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        title: updated.title,
        from: feedback.status,
        to: status,
        actorName,
      },
    });
    this.notifier.notify(updated, userId, {
      actorName: actorName ?? 'Someone',
      status: { from: feedback.status, to: status },
    });
    return updated;
  }

  async updateFeedback(userId: string, id: string, dto: UpdateFeedbackDto) {
    const { feedback } = await this.assertCanAccessFeedback(userId, id);
    if (feedback.deletedAt) {
      throw new BadRequestException(coded('FEEDBACK_DELETED', 'A deleted feedback cannot be changed'));
    }
    // A report created without a description may stay without one; one that has a description keeps it.
    if (dto.description !== undefined && !dto.description.trim() && feedback.description) {
      throw new BadRequestException(coded('FEEDBACK_DESCRIPTION_REQUIRED', 'Description cannot be empty'));
    }
    if (dto.title !== undefined && !dto.title.trim()) {
      throw new BadRequestException(coded('FEEDBACK_TITLE_REQUIRED', 'Title cannot be empty'));
    }
    const updated = await this.prisma.feedback.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined ? { description: dto.description || null } : {}),
      },
    });
    await this.appendEvent({
      feedbackId: id,
      userId,
      action: 'FEEDBACK_EDITED',
      detail: 'Feedback content updated',
      metadata: {
        titleChanged: dto.title !== undefined && dto.title !== feedback.title,
        descriptionChanged: dto.description !== undefined && dto.description !== (feedback.description || ''),
      } as unknown as Prisma.InputJsonValue,
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId, true);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback',
      action: 'updated',
      entityId: id,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        title: updated.title,
        actorName,
        titleChanged: dto.title !== undefined && dto.title !== feedback.title,
        descriptionChanged:
          dto.description !== undefined && dto.description !== (feedback.description || ''),
      },
    });
    if (
      (dto.title !== undefined && dto.title !== feedback.title) ||
      (dto.description !== undefined && dto.description !== (feedback.description || ''))
    ) {
      this.notifier.notify(updated, userId, { actorName: actorName ?? 'Someone', edited: true });
    }
    return updated;
  }

  async removeFeedback(userId: string, id: string) {
    const { feedback } = await this.assertCanAccessFeedback(userId, id);
    await this.prisma.feedback.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        status: FeedbackStatus.CLOSED,
      },
    });
    await this.appendEvent({
      feedbackId: id,
      userId,
      action: 'FEEDBACK_DELETED',
      detail: 'Feedback deleted',
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback',
      action: 'deleted',
      entityId: id,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        title: feedback.title,
        actorName,
      },
    });
    return { success: true };
  }

  async listComments(userId: string, feedbackId: string) {
    await this.assertCanAccessFeedback(userId, feedbackId);
    return this.prisma.feedbackComment.findMany({
      where: { feedbackId },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { email: true } } },
    });
  }

  async addComment(
    userId: string,
    feedbackId: string,
    dto: { comment: string; attachments?: FeedbackAttachmentRef[]; parentCommentId?: string },
  ) {
    const { isRoot, isOwner, feedback } = await this.assertCanAccessFeedback(userId, feedbackId);
    if (!isRoot && !isOwner) {
      throw new ForbiddenException(coded('FEEDBACK_COMMENT_NOT_ALLOWED', 'You are not allowed to comment on this feedback'));
    }

    if (dto.parentCommentId) {
      const parent = await this.prisma.feedbackComment.findUnique({
        where: { id: dto.parentCommentId },
        select: { id: true, feedbackId: true },
      });
      if (!parent || parent.feedbackId !== feedbackId) {
        throw new NotFoundException(coded('FEEDBACK_REPLY_TARGET_NOT_FOUND', 'Reply target comment not found'));
      }
    }

    const attachmentsJson: Prisma.InputJsonValue | undefined =
      dto.attachments && dto.attachments.length > 0
        ? (dto.attachments as unknown as Prisma.InputJsonValue)
        : undefined;

    const created = await this.prisma.feedbackComment.create({
      data: {
        feedbackId,
        userId,
        comment: dto.comment,
        attachments: attachmentsJson,
        parentCommentId: dto.parentCommentId || null,
      },
      include: { user: { select: { email: true } } },
    });
    await this.appendEvent({
      feedbackId,
      userId,
      action: dto.parentCommentId ? 'COMMENT_REPLIED' : 'COMMENT_ADDED',
      detail: dto.comment.slice(0, 120),
      metadata: dto.parentCommentId
        ? ({ parentCommentId: dto.parentCommentId } as unknown as Prisma.InputJsonValue)
        : undefined,
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId, true);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback_comment',
      action: 'comment_added',
      entityId: created.id,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        feedbackId,
        feedbackTitle: feedback.title,
        parentCommentId: dto.parentCommentId ?? null,
        actorName,
        commentPreview: dto.comment.slice(0, 200),
      },
    });
    this.notifier.notify(feedback, userId, { actorName: actorName ?? 'Someone', comments: [dto.comment] });
    // The reporter answered an "Awaiting reply" item: the ball is back with the developers.
    // Only the reporter's own comment flips it; the change is audited like a manual one.
    if (isOwner && feedback.status === FeedbackStatus.AWAITING_REPLY) {
      await this.applyStatus(userId, feedback, FeedbackStatus.IN_PROGRESS);
    }
    return created;
  }

  async updateComment(
    userId: string,
    feedbackId: string,
    commentId: string,
    dto: { comment: string },
  ) {
    const { feedback } = await this.assertCanAccessFeedback(userId, feedbackId);
    const existing = await this.prisma.feedbackComment.findUnique({
      where: { id: commentId },
    });
    if (!existing || existing.feedbackId !== feedbackId) {
      throw new NotFoundException(coded('FEEDBACK_COMMENT_NOT_FOUND', 'Comment not found'));
    }
    if (existing.userId !== userId) {
      throw new ForbiddenException(coded('FEEDBACK_COMMENT_EDIT_NOT_YOURS', 'You can only edit your own comments'));
    }

    const updated = await this.prisma.feedbackComment.update({
      where: { id: commentId },
      data: { comment: dto.comment, editedAt: new Date() },
      include: { user: { select: { email: true } } },
    });
    await this.appendEvent({
      feedbackId,
      userId,
      action: 'COMMENT_EDITED',
      detail: dto.comment.slice(0, 120),
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback_comment',
      action: 'comment_updated',
      entityId: commentId,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        feedbackId,
        feedbackTitle: feedback.title,
        actorName,
        commentPreview: dto.comment.slice(0, 200),
      },
    });
    return updated;
  }

  async removeComment(userId: string, feedbackId: string, commentId: string) {
    const { feedback, isRoot } = await this.assertCanAccessFeedback(
      userId,
      feedbackId,
    );
    const existing = await this.prisma.feedbackComment.findUnique({
      where: { id: commentId },
    });
    if (!existing || existing.feedbackId !== feedbackId) {
      throw new NotFoundException(coded('FEEDBACK_COMMENT_NOT_FOUND', 'Comment not found'));
    }
    if (existing.userId !== userId && !isRoot) {
      throw new ForbiddenException(coded('FEEDBACK_COMMENT_DELETE_NOT_YOURS', 'You can only delete your own comments'));
    }

    // Hard delete; replies survive because parent_comment_id is ON DELETE SET NULL.
    await this.prisma.feedbackComment.delete({ where: { id: commentId } });
    await this.appendEvent({
      feedbackId,
      userId,
      action: 'COMMENT_DELETED',
      detail: existing.comment.slice(0, 120),
    });
    const recipients = await this.recipientUserIdsForFeedback(feedback.userId, userId);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'feedback_comment',
      action: 'comment_deleted',
      entityId: commentId,
      actorUserId: userId,
      userIds: recipients,
      payload: {
        feedbackId,
        feedbackTitle: feedback.title,
        actorName,
      },
    });
    return { success: true };
  }

  async listHistory(userId: string, feedbackId: string) {
    await this.assertCanAccessFeedback(userId, feedbackId);
    return this.prisma.feedbackEvent.findMany({
      where: { feedbackId },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { email: true } } },
    });
  }
}
