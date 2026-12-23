import { getLaunchView } from "@/lib/launch-pricing";
import { getChangelog, getPublicPlans, getPublicRates, getRegistryVersion, getStatusSummary } from "@/lib/platform-data";

/** Starts the reads of the home page, /pricing and the frame; each keeps itself warm from then on (upstream-json.ts). */
export function warmPlatformData(): void {
  void Promise.allSettled([
    getPublicPlans(),
    getPublicRates(),
    getLaunchView(),
    getChangelog(),
    getStatusSummary(),
    getRegistryVersion("basefyio-js"),
    getRegistryVersion("basefyio-cli"),
  ]);
}
