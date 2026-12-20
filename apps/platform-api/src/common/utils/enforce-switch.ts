import { Logger } from '@nestjs/common';

/** An env switch is on for `on`, `1`, `true` or `yes` (any case); anything else, or unset, is off. */
export function envSwitchOn(value: string | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase();
  return v === 'on' || v === '1' || v === 'true' || v === 'yes';
}

/** Least time between two warning lines of one counter. */
const LOG_EVERY_MS = 60_000;

/**
 * Counts requests a tighter rule would refuse while its switch is still off, so the owner can see
 * who would be affected before turning it on. Logs one warning line at most once a minute with the
 * running total since the process started and the latest case.
 */
export class WouldDenyCounter {
  private count = 0;
  private lastLogAt = 0;

  constructor(
    private readonly logger: Pick<Logger, 'warn'>,
    /** Names the switch, e.g. `REALTIME_PRESENCE_KEY_PIN=on would prefix this presence key`. */
    private readonly what: string,
    private readonly now: () => number = Date.now,
  ) {}

  get total(): number {
    return this.count;
  }

  hit(detail: string): void {
    this.count++;
    const t = this.now();
    if (this.lastLogAt !== 0 && t - this.lastLogAt < LOG_EVERY_MS) return;
    this.lastLogAt = t;
    this.logger.warn(`would-deny: ${this.what} (${this.count} since start; latest: ${detail})`);
  }
}
