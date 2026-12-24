import { NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

/** In-memory stand-in honouring the where clauses markRead uses. */
function fakePrisma() {
  const rows = [{ id: 'n1', userId: 'alice', readAt: null as Date | null }];
  return {
    rows,
    notification: {
      updateMany: async ({ where, data }: any) => {
        const hit = rows.filter((r) => r.id === where.id && r.userId === where.userId && !r.readAt);
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
      findFirst: async ({ where }: any) => rows.find((r) => r.id === where.id && r.userId === where.userId) ?? null,
    },
  };
}

describe('NotificationsService.markRead', () => {
  it('marks the owner row read', async () => {
    const p = fakePrisma();
    await new NotificationsService(p as any).markRead('alice', 'n1');
    expect(p.rows[0].readAt).toBeInstanceOf(Date);
  });

  it('refuses another user and leaves the row unread', async () => {
    const p = fakePrisma();
    await expect(new NotificationsService(p as any).markRead('bob', 'n1')).rejects.toBeInstanceOf(NotFoundException);
    expect(p.rows[0].readAt).toBeNull();
  });

  it('is idempotent for an already-read own row', async () => {
    const s = new NotificationsService(fakePrisma() as any);
    await s.markRead('alice', 'n1');
    await expect(s.markRead('alice', 'n1')).resolves.toEqual({ success: true });
  });
});

it('list refuses a cursor that is no date', async () => {
  await expect(new NotificationsService(fakePrisma() as any).list('alice', 50, 'yesterday-ish')).rejects.toThrow('ISO date');
});

it('paging shows every notification once, also those written in the same moment', async () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
  // Five in one moment, where the first page ends in the middle of them.
  const rows = [at(9), at(5), at(5), at(5), at(5), at(5), at(1)].map((createdAt, i) => ({ id: `n${i}`, userId: 'alice', createdAt, readAt: null }));
  const findMany = async ({ where, take }: any) =>
    rows
      .filter((r) => {
        const c = where.createdAt;
        const inTime = !c || (c instanceof Date ? r.createdAt.getTime() === c.getTime() : r.createdAt < c.lt);
        return inTime && (!where.id || r.id < where.id.lt);
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, take);
  const svc = new NotificationsService({ notification: { findMany, count: async () => 7 } } as any);
  const seen: string[] = [];
  let before: string | undefined;
  for (let i = 0; i < 10; i++) {
    const page = await svc.list('alice', 3, before);
    seen.push(...page.items.map((n) => n.id));
    if (!page.nextBefore) break;
    before = page.nextBefore.toISOString();
  }
  expect([...seen].sort()).toEqual(rows.map((r) => r.id).sort());
});
