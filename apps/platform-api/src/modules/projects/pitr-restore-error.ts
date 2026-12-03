/**
 * A restore failure with a message fit for the dashboard (`userMessage`) and
 * one for the operator (`detail`). `alert` marks failures the platform team
 * should look at rather than ones the customer can fix.
 */
export class PitrRestoreError extends Error {
  constructor(
    readonly userMessage: string,
    readonly detail: string,
    readonly alert: boolean,
  ) {
    super(detail);
    this.name = 'PitrRestoreError';
  }
}
