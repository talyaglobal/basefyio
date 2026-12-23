import { BadRequestException } from '@nestjs/common';

/**
 * A whole number from the query string. Text that is no number is a 400 naming the parameter:
 * as NaN it would pass every Math.min/Math.max bound and reach the database.
 */
export function parseIntQuery(name: string, raw?: string): number | undefined {
  if (!raw) return undefined;
  const n = parseInt(raw, 10);
  if (!Number.isSafeInteger(n)) throw new BadRequestException(`Query parameter "${name}" must be a whole number`);
  return n;
}
