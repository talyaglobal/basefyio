import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRetry } from '../dashboard-boot';
import { retryStylesheet, stylesheetFailed } from '../stylesheet-retry';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('withRetry', () => {
  it('returns the first success after failures', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(new Error('502')).mockResolvedValue('ok');
    const result = withRetry(attempt, () => false, [10, 10]);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe('ok');
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('rejects with the last error when every attempt failed', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('down'));
    const result = expect(withRetry(attempt, () => false, [10, 10])).rejects.toThrow('down');
    await vi.runAllTimersAsync();
    await result;
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('stops when the caller is gone', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('down'));
    await expect(withRetry(attempt, () => true, [10])).rejects.toThrow('down');
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

function fakeLink(href: string) {
  const copies: any[] = [];
  const link = {
    href,
    ownerDocument: { createElement: () => ({ dataset: {}, remove: vi.fn() }) },
    after: (copy: any) => copies.push(copy),
  };
  return { link: link as unknown as HTMLLinkElement, copies };
}

describe('retryStylesheet', () => {
  it('asks again after a failure and stops once a copy loads', async () => {
    const { link, copies } = fakeLink('/_next/static/a.css');
    const giveUp = vi.fn();
    retryStylesheet(link, giveUp, [10, 10]);
    retryStylesheet(link, giveUp, [10, 10]);
    await vi.advanceTimersByTimeAsync(10);
    expect(copies).toHaveLength(1);
    copies[0].onerror();
    await vi.advanceTimersByTimeAsync(10);
    expect(copies).toHaveLength(2);
    copies[1].onload();
    await vi.runAllTimersAsync();
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('gives up after the last attempt', async () => {
    const { link, copies } = fakeLink('/_next/static/b.css');
    const giveUp = vi.fn();
    retryStylesheet(link, giveUp, [10]);
    await vi.advanceTimersByTimeAsync(10);
    copies[0].onerror();
    expect(giveUp).toHaveBeenCalledTimes(1);
  });
});

describe('stylesheetFailed', () => {
  const link = (sheet: unknown) => ({ sheet }) as unknown as HTMLLinkElement;

  it('treats a missing or empty sheet as failed', () => {
    expect(stylesheetFailed(link(null))).toBe(true);
    expect(stylesheetFailed(link({ cssRules: [] }))).toBe(true);
    expect(stylesheetFailed(link({ cssRules: [{}] }))).toBe(false);
  });
});
