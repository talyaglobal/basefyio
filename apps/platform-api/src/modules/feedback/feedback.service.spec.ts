import { BadRequestException } from '@nestjs/common';
import { FeedbackService } from './feedback.service';

function make(feedback: Record<string, unknown>) {
  const prisma = {
    feedback: { findUnique: jest.fn().mockResolvedValue(feedback), update: jest.fn() },
    user: { findUnique: jest.fn().mockResolvedValue({ role: 'ROOT' }) },
  };
  const service = new FeedbackService(prisma as any, {} as any, {} as any, {} as any, {} as any);
  return { service, prisma };
}

describe('feedback edits', () => {
  it('refuses a status change on a deleted feedback', async () => {
    const { service, prisma } = make({ id: 'f', userId: 'u', deletedAt: new Date(), status: 'CLOSED' });
    await expect(service.updateStatus('root', 'f', 'OPEN' as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.feedback.update).not.toHaveBeenCalled();
  });

  it('refuses an edit of a deleted feedback', async () => {
    const { service } = make({ id: 'f', userId: 'u', deletedAt: new Date(), description: 'x' });
    await expect(service.updateFeedback('root', 'f', { title: 't' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to blank an existing description', async () => {
    const { service, prisma } = make({ id: 'f', userId: 'u', deletedAt: null, description: 'text', title: 't' });
    await expect(service.updateFeedback('root', 'f', { description: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.feedback.update).not.toHaveBeenCalled();
  });
});

describe('feedback author', () => {
  it('stores the account email when the token carries none', async () => {
    const prisma = {
      feedback: { create: jest.fn().mockResolvedValue({ id: 'f', title: 't', type: 'GENERAL', createdAt: new Date() }) },
      feedbackEvent: { create: jest.fn() },
      user: {
        findUnique: jest.fn().mockResolvedValue({ firstName: 'A', lastName: 'B', email: 'a@b.com' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const realtime = { publish: jest.fn() };
    const email = { sendFeedbackNotification: jest.fn().mockResolvedValue(undefined) };
    const service = new FeedbackService(prisma as any, email as any, {} as any, realtime as any, {} as any);
    await service.create({ userId: 'u', email: '', url: '/x', title: 't' } as any);
    expect(prisma.feedback.create.mock.calls[0][0].data.email).toBe('a@b.com');
  });
});

describe('awaiting reply', () => {
  function makeComment(feedback: Record<string, unknown>, role: string) {
    const prisma = {
      feedback: { findUnique: jest.fn().mockResolvedValue(feedback), update: jest.fn().mockResolvedValue({ id: 'f', title: 't' }) },
      feedbackComment: { create: jest.fn().mockResolvedValue({ id: 'c1' }), findUnique: jest.fn() },
      feedbackEvent: { create: jest.fn() },
      user: {
        findUnique: jest.fn().mockResolvedValue({ role, firstName: 'A', lastName: 'B', email: 'a@b.com' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const realtime = { publish: jest.fn() };
    const notifier = { notify: jest.fn() };
    const service = new FeedbackService(prisma as any, {} as any, {} as any, realtime as any, notifier as any);
    return { service, prisma, realtime };
  }

  it('flips to IN_PROGRESS and audits it when the reporter comments', async () => {
    const { service, prisma, realtime } = makeComment(
      { id: 'f', userId: 'rep', deletedAt: null, status: 'AWAITING_REPLY', doneAt: null, title: 't' },
      'USER',
    );
    await service.addComment('rep', 'f', { comment: 'here is the answer' });
    expect(prisma.feedback.update).toHaveBeenCalledWith({
      where: { id: 'f' },
      data: { status: 'IN_PROGRESS', doneAt: null },
    });
    const actions = prisma.feedbackEvent.create.mock.calls.map((c: any[]) => c[0].data.action);
    expect(actions).toContain('STATUS_CHANGED');
    expect(realtime.publish.mock.calls.some((c: any[]) => c[0].action === 'status_changed' && c[0].payload.to === 'IN_PROGRESS')).toBe(true);
  });

  it('keeps the status when somebody else comments', async () => {
    const { service, prisma } = makeComment(
      { id: 'f', userId: 'rep', deletedAt: null, status: 'AWAITING_REPLY', doneAt: null, title: 't' },
      'ROOT',
    );
    await service.addComment('root', 'f', { comment: 'any news?' });
    expect(prisma.feedback.update).not.toHaveBeenCalled();
  });

  it('does not touch other statuses when the reporter comments', async () => {
    const { service, prisma } = makeComment(
      { id: 'f', userId: 'rep', deletedAt: null, status: 'OPEN', doneAt: null, title: 't' },
      'USER',
    );
    await service.addComment('rep', 'f', { comment: 'hi' });
    expect(prisma.feedback.update).not.toHaveBeenCalled();
  });

  it('lets only staff set it', async () => {
    const { service } = make({ id: 'f', userId: 'rep', deletedAt: null, status: 'OPEN' });
    (service as any).prisma.user.findUnique.mockResolvedValue({ role: 'USER' });
    await expect(service.updateStatus('rep', 'f', 'AWAITING_REPLY' as any)).rejects.toThrow(/Only the basefyio team can set another status/);
  });

  it('lists lastCommentByUserId with each row', async () => {
    const rows = [
      { id: 'a', _count: { comments: 2 } },
      { id: 'b', _count: { comments: 0 } },
    ];
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ role: 'USER' }) },
      feedback: { findMany: jest.fn().mockResolvedValue(rows), groupBy: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      feedbackComment: { findMany: jest.fn().mockResolvedValue([{ feedbackId: 'a', userId: 'root' }]) },
    };
    const service = new FeedbackService(prisma as any, {} as any, {} as any, {} as any, {} as any);
    const page = await service.findPageForUser('rep', { limit: 25, status: 'AWAITING_REPLY' as any });
    expect(page.items.map((i: any) => [i.id, i.lastCommentByUserId])).toEqual([['a', 'root'], ['b', null]]);
    expect(prisma.feedbackComment.findMany.mock.calls[0][0].where).toEqual({ feedbackId: { in: ['a'] } });
  });
});
