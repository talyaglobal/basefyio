import { FeedbackNotifierService } from './feedback-notifier.service';

const item = (id = 'f1') => ({ id, userId: 'reporter', title: 'Button' });

function world() {
  const prisma: any = {
    user: { findUnique: jest.fn(async () => ({ email: 'r@example.com' })) },
    feedback: { findMany: jest.fn(async () => []), updateMany: jest.fn() },
  };
  const email: any = { sendFeedbackUpdate: jest.fn(async () => undefined) };
  const realtime: any = { publish: jest.fn(async () => undefined) };
  const leader: any = { isLeader: jest.fn(() => true) };
  return { service: new FeedbackNotifierService(prisma, email, realtime, leader), prisma, email, realtime, leader };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('FeedbackNotifierService', () => {
  it('sends one notice for a comment and a status change made seconds apart', async () => {
    const w = world();
    w.service.notify(item(), 'admin', { actorName: 'Ada', comments: ['Fixed'] });
    await jest.advanceTimersByTimeAsync(5_000);
    w.service.notify(item(), 'admin', { actorName: 'Ada', status: { from: 'OPEN', to: 'DONE' } });
    await jest.advanceTimersByTimeAsync(19_000);
    expect(w.email.sendFeedbackUpdate).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(w.email.sendFeedbackUpdate).toHaveBeenCalledTimes(1);
    expect(w.realtime.publish.mock.calls[0][0].payload).toEqual({
      title: 'Button',
      summary: 'Ada commented. Status changed from open to done.',
      change: { autoClosed: false, commented: true, from: 'OPEN', to: 'DONE', edited: false },
      actorName: 'Ada',
    });
  });

  it('writes the mail in the saved language of the reporter', async () => {
    const w = world();
    w.prisma.user.findUnique.mockResolvedValue({ email: 'r@example.com', locale: 'tr' });
    w.service.notify(item(), 'admin', { actorName: 'Ada', comments: ['Fixed'] });
    await jest.advanceTimersByTimeAsync(21_000);
    expect(w.email.sendFeedbackUpdate.mock.calls[0][2]).toEqual({ userLocale: 'tr' });
  });

  it('sends the notices it still holds when the process stops, each once', async () => {
    const w = world();
    w.service.notify(item('f1'), 'admin', { actorName: 'Ada', status: { from: 'OPEN', to: 'DONE' } });
    w.service.notify(item('f2'), 'admin', { actorName: 'Ada', status: { from: 'OPEN', to: 'DONE' } });
    await w.service.onModuleDestroy();
    expect(w.email.sendFeedbackUpdate.mock.calls.map((c: any[]) => c[1].feedbackId).sort()).toEqual(['f1', 'f2']);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(w.email.sendFeedbackUpdate).toHaveBeenCalledTimes(2);
  });

  it('does not hold up the stop when the mail server hangs', async () => {
    const w = world();
    w.email.sendFeedbackUpdate.mockReturnValue(new Promise(() => undefined));
    w.service.notify(item(), 'admin', { actorName: 'Ada', status: { from: 'OPEN', to: 'DONE' } });
    const stopped = jest.fn();
    void w.service.onModuleDestroy().then(stopped);
    await jest.advanceTimersByTimeAsync(7_000);
    expect(stopped).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1_500);
    expect(stopped).toHaveBeenCalled();
  });

  it('never tells people about their own change', async () => {
    const w = world();
    w.service.notify(item(), 'reporter', { actorName: 'R', status: { from: 'OPEN', to: 'DONE' } });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(w.email.sendFeedbackUpdate).not.toHaveBeenCalled();
  });

  it('closes finished items on the leader only', async () => {
    const w = world();
    w.leader.isLeader.mockReturnValue(false);
    await w.service.autoClose();
    expect(w.prisma.feedback.findMany).not.toHaveBeenCalled();
  });
});
