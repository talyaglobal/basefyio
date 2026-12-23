import { FeedbackService } from './feedback.service';

function make(role: string, rows: Array<Record<string, unknown>>) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ role }) },
    feedbackComment: { findMany: jest.fn().mockResolvedValue([]) },
    feedback: {
      findMany: jest.fn().mockResolvedValue(rows),
      groupBy: jest
        .fn()
        .mockResolvedValueOnce([
          { status: 'OPEN', _count: { _all: 3 } },
          { status: 'DONE', _count: { _all: 1 } },
        ])
        .mockResolvedValueOnce([
          { type: 'BUG', _count: { _all: 2 } },
          { type: 'GENERAL', _count: { _all: 1 } },
          { type: 'FEATURE', _count: { _all: 4 } },
        ]),
      count: jest.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(9),
    },
  };
  const service = new FeedbackService(prisma as any, {} as any, {} as any, {} as any, {} as any);
  return { service, prisma };
}

const row = (id: string) => ({ id, title: id, _count: { comments: 2 }, comments: [] });

describe('feedback list paging (#378)', () => {
  it('returns one page, a cursor and the counters', async () => {
    const { service, prisma } = make('ROOT', [row('a'), row('b'), row('c')]);
    const res = await service.findPageForUser('root', { limit: 2 });
    expect(prisma.feedback.findMany.mock.calls[0][0].take).toBe(3);
    expect(res.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(res.items[0]).toMatchObject({ commentCount: 2 });
    expect(res.items[0]).not.toHaveProperty('_count');
    expect(res.nextCursor).toBe('b');
    expect(res.counts).toEqual({ status: { OPEN: 3, DONE: 1 }, issue: 3, idea: 4, deleted: 5, total: 9 });
  });

  it('has no cursor on the last page and passes the cursor on', async () => {
    const { service, prisma } = make('ROOT', [row('c')]);
    const res = await service.findPageForUser('root', { limit: 2, cursor: 'b' });
    const args = prisma.feedback.findMany.mock.calls[0][0];
    expect(args.cursor).toEqual({ id: 'b' });
    expect(args.skip).toBe(1);
    expect(res.nextCursor).toBeNull();
  });

  it('scopes a non-root user to their own live reports, even when deleted rows are asked for', async () => {
    const { service, prisma } = make('USER', []);
    prisma.feedback.count = jest.fn().mockResolvedValue(0);
    await service.findPageForUser('u1', { limit: 25, includeDeleted: true });
    const where = prisma.feedback.findMany.mock.calls[0][0].where;
    expect(where.AND).toContainEqual({ userId: 'u1' });
    expect(where.AND).toContainEqual({ deletedAt: null });
  });

  it('leaves comments out when asked, keeping the count', async () => {
    const { service, prisma } = make('ROOT', [row('a')]);
    await service.findPageForUser('root', { limit: 25, withComments: false });
    const include = prisma.feedback.findMany.mock.calls[0][0].include;
    expect(include.comments).toBeUndefined();
    expect(include._count).toEqual({ select: { comments: true } });
  });

  it('maps ISSUE and IDEA to the feature type', async () => {
    const { service, prisma } = make('ROOT', []);
    await service.findPageForUser('root', { limit: 25, type: 'IDEA', status: 'OPEN' as any });
    const where = prisma.feedback.findMany.mock.calls[0][0].where;
    expect(where.AND).toContainEqual({ type: 'FEATURE' });
    expect(where.AND).toContainEqual({ status: 'OPEN' });
  });
});
