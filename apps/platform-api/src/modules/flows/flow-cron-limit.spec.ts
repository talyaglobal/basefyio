import { BadRequestException } from '@nestjs/common';
import { parseCron } from './flows.service';

describe('parseCron (flows)', () => {
  it('accepts an ordinary schedule', () => {
    expect(parseCron('*/5 8-18 * * 1-5').next()).toBeTruthy();
  });

  it('accepts every minute listed one by one', () => {
    expect(parseCron(`${Array.from({ length: 60 }, (_, i) => i).join(',')} * * * *`).next()).toBeTruthy();
  });

  it('refuses a long list before the parser expands it in memory', () => {
    const list = `${Array(400_000).fill('0-59').join(',')} * * * *`;
    const before = Date.now();
    let error: unknown;
    try {
      parseCron(list);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    // The message names the limit and does not echo two megabytes back.
    expect((error as Error).message).toBe('A cron expression may be at most 500 characters');
    expect(Date.now() - before).toBeLessThan(100);
  });
});
