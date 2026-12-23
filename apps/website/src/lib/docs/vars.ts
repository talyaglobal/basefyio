import { getAppPortalUrl, getAppSignupUrl, getPublicApiUrl } from "@/lib/site-url";
import { statusUrl } from "@/lib/public-hosts";
import { ENTERPRISE, LAUNCH, PLAN_DATA } from "@/lib/content/plan-facts";

/**
 * Values a docs page writes as {{NAME}}: they depend on the installation (a self-hosted
 * install has its own API address), so they are filled in when the page is rendered, inside
 * code blocks too. scripts/docs-manifest.mjs rejects any other name.
 */
export function docsVars(): Record<string, string> {
  let appHost = "app.basefyio.com";
  try {
    appHost = new URL(getAppPortalUrl()).host;
  } catch {
    // keep the default
  }
  return {
    API_URL: getPublicApiUrl(),
    APP_URL: getAppPortalUrl(),
    SIGNUP_URL: getAppSignupUrl(),
    APP_HOST: appHost,
    STATUS_URL: statusUrl(),
    // Plan prices come from src/lib/content/plan-facts.json, never typed into a page.
    PRO_REGULAR_PER_MONTH: LAUNCH.proRegularPerMonth,
    ENTERPRISE_FROM: ENTERPRISE.from,
    ENTERPRISE_REGULAR_FROM: ENTERPRISE.regularFrom,
    FREE_MAX_MEMBERS: String(PLAN_DATA.plans.free.maxTeamMembers),
    PRO_MAX_MEMBERS: String(PLAN_DATA.plans.pro.maxTeamMembers),
    ENTERPRISE_MAX_MEMBERS: String(ENTERPRISE.limits.maxTeamMembers),
  };
}

export function fillDocsVars(text: string, vars = docsVars()): string {
  return text.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => vars[name] ?? whole);
}
