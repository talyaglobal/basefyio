import type { PrivacyRegion } from "@/lib/privacy-region";

export type ConsentChoice = "granted" | "denied";

export const CONSENT_KEY = "bf_analytics_consent";
export const OPEN_SETTINGS_EVENT = "bf:cookie-settings";

/**
 * Analytics need a yes before they load everywhere except the explicit allow-list (the United
 * States, where a no turns them off). An unknown time zone is not on the list, so it is asked too.
 */
export function needsOptIn(region: PrivacyRegion | null): boolean {
  return region !== "us";
}

/** A Global Privacy Control signal is a refusal everywhere, whatever was stored. */
export function analyticsAllowed(
  region: PrivacyRegion | null,
  choice: ConsentChoice | null,
  globalPrivacyControl: boolean,
): boolean {
  if (globalPrivacyControl) return false;
  if (choice) return choice === "granted";
  return !needsOptIn(region);
}
