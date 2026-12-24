import { getAppPortalUrl, getAppSignupUrl, getPublicApiUrl } from "@/lib/site-url";
import { statusUrl } from "@/lib/public-hosts";
import { ENTERPRISE, LAUNCH, PLAN_DATA } from "@/lib/content/plan-facts";
import { formatFigure, formatUsd } from "@/lib/i18n/numbers";
import type { Translator } from "@/i18n/translator";

/**
 * Values a docs page writes as {{NAME}}: they depend on the installation (a self-hosted
 * install has its own API address), so they are filled in when the page is rendered, inside
 * code blocks too. scripts/docs-manifest.mjs rejects any other name. `t` and `locale` are those
 * of the page's own text: a price is a phrase of its language.
 */
export function docsVars(t: Translator<"docs.plans">, locale: string): Record<string, string> {
  let appHost = "app.basefyio.com";
  try {
    appHost = new URL(getAppPortalUrl()).host;
  } catch {
    // keep the default
  }
  const perMonth = (usd: number) => t("perMonth", { price: formatUsd(usd, locale) });
  return {
    API_URL: getPublicApiUrl(),
    APP_URL: getAppPortalUrl(),
    SIGNUP_URL: getAppSignupUrl(),
    APP_HOST: appHost,
    STATUS_URL: statusUrl(),
    // Plan prices come from src/lib/content/plan-facts.json, never typed into a page.
    PRO_REGULAR_PER_MONTH: perMonth(LAUNCH.proRegularUsd),
    ENTERPRISE_FROM: perMonth(ENTERPRISE.fromUsd),
    ENTERPRISE_REGULAR_FROM: perMonth(ENTERPRISE.regularFromUsd),
    FREE_MAX_MEMBERS: formatFigure(PLAN_DATA.plans.free.maxTeamMembers, locale),
    PRO_MAX_MEMBERS: formatFigure(PLAN_DATA.plans.pro.maxTeamMembers, locale),
    ENTERPRISE_MAX_MEMBERS: formatFigure(ENTERPRISE.limits.maxTeamMembers, locale),
  };
}

export function fillDocsVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => vars[name] ?? whole);
}
