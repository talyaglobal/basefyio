import { HttpException } from '@nestjs/common';

/** A charge the processor answered without an error and without the money. The message is the status it gave. */
export class ChargeNotCompleted extends Error {}

/** Statuses the dashboard has a sentence for. */
const KNOWN = new Set(['requires_payment_method', 'requires_action', 'processing', 'canceled']);

export const outcomeOfStatus = (status: unknown): string => (typeof status === 'string' && KNOWN.has(status) ? status : 'incomplete');

/**
 * Why a charge took no money, as an id for the dashboard's own sentence. `refused` means the processor said why
 * in its own words (`reason` of the refusal), which are shown as they are.
 */
export function chargeOutcome(err: unknown): string {
  if (err instanceof ChargeNotCompleted) return outcomeOfStatus(err.message);
  const body = err instanceof HttpException ? (err.getResponse() as { details?: { status?: unknown } }) : undefined;
  return typeof body?.details?.status === 'string' ? body.details.status : 'refused';
}
