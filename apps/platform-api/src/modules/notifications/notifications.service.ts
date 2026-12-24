import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { readStoredNotification } from './stored-notification';

export type NotificationSeverity = 'critical' | 'warning' | 'info';

/** Notifications carry no severity of their own; until they do it follows from the type. Anything unlisted is info. */
const SEVERITY_BY_TYPE: Record<string, NotificationSeverity> = { 'project.purge_warning': 'warning' };

/** A row from before `kind` existed gets it from its text, so the dashboard can show it in the reader's language too. */
function withKind<T extends { title: string; message: string; kind: string | null }>(row: T): T {
  return row.kind ? row : { ...row, ...readStoredNotification(row) };
}

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, limit = 50, before?: string) {
    const take = Math.min(Math.max(limit, 1), 100);
    if (before && Number.isNaN(Date.parse(before))) throw new BadRequestException('"before" must be an ISO date');
    const where = { userId, ...(before ? { createdAt: { lt: new Date(before) } } : {}) };
    const [items, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    if (items.length < take) return { items: items.map(withKind), unreadCount, nextBefore: null };
    // The next page starts before this moment, so the rest written in the same one belongs to this page.
    const last = items[take - 1];
    const sameMoment = await this.prisma.notification.findMany({
      where: { userId, createdAt: last.createdAt, id: { lt: last.id } },
      orderBy: { id: 'desc' },
      take: 100,
    });
    return { items: [...items, ...sameMoment].map(withKind), unreadCount, nextBefore: last.createdAt };
  }

  async unreadBySeverity(userId: string): Promise<Record<NotificationSeverity, number>> {
    const groups = await this.prisma.notification.groupBy({
      by: ['type'],
      where: { userId, readAt: null },
      _count: { _all: true },
    });
    const counts = { critical: 0, warning: 0, info: 0 };
    for (const g of groups) counts[SEVERITY_BY_TYPE[g.type] ?? 'info'] += g._count._all;
    return counts;
  }

  async markRead(userId: string, id: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (!count) {
      // Already read is fine; someone else's row or a missing id is a 404.
      const own = await this.prisma.notification.findFirst({ where: { id, userId }, select: { id: true } });
      if (!own) throw new NotFoundException('Notification not found');
    }
    return { success: true };
  }

  async markAllRead(userId: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: count };
  }

  /** Delete the caller's own notifications; other users' rows are never matched. */
  async clear(userId: string) {
    const { count } = await this.prisma.notification.deleteMany({ where: { userId } });
    return { deleted: count };
  }
}
