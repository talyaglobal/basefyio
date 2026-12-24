/** system_settings keys of a plan change that waits for the end of the paid period (BillingService writes them). */
export const scheduledFreeKey = (teamId: string) => `billing_scheduled_free:${teamId}`;
export const scheduledPlanKey = (teamId: string) => `billing_scheduled_plan:${teamId}`;
