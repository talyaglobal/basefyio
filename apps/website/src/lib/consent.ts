import type { PrivacyRegion } from "@/lib/privacy-region";

export type ConsentChoice = "granted" | "denied";

export const CONSENT_KEY = "bf_analytics_consent";
export const OPEN_SETTINGS_EVENT = "bf:cookie-settings";

/** The EEA, the UK and Türkiye need a yes before analytics load; elsewhere a no turns them off. */
export function needsOptIn(region: PrivacyRegion | null): boolean {
  return region === "eu" || region === "tr";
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
