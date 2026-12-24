import { ENTERPRISE, LAUNCH, PLAN_DATA } from "@/lib/content/plan-facts";
import { formatNumber, formatUsd } from "@/lib/i18n/numbers";
import type { Translator } from "@/i18n/translator";

type PlanWords = Translator<"docs.plans">;

/** The columns of the plan table on Pricing & limits. */
export const planLimitHeader = (t: PlanWords): string[] => ["", "Free", "Pro", t("enterprise")];

/**
 * The rows of that table: label, Free, Pro, Enterprise (src/lib/content/plan-facts.json). Prices are the launch
 * prices with the regular price beside them; static docs never name the end date.
 */
export function planLimitRows(t: PlanWords, locale: string): Array<[string, string, string, string]> {
  const { free, pro } = PLAN_DATA.plans;
  const usd = (n: number) => formatUsd(n, locale);
  const int = (n: number) => formatNumber(n, locale);
  const gb = (n: number) => `${int(n)} GB`;
  const included = t("values.included");
  const embeddings = t("values.embeddings", { tokens: int(1_000_000) });
  type Limits = { [K in keyof typeof ENTERPRISE.limits]: number | null };
  const row = (label: string, cell: (limits: Limits) => string): [string, string, string, string] => [label, cell(free), cell(pro), cell(ENTERPRISE.limits)];
  return [
    [
      t("rows.price"),
      usd(free.priceUsdPerMonth),
      t("values.proPrice", { price: usd(pro.priceUsdPerMonth), regular: usd(LAUNCH.proRegularUsd) }),
      t("values.enterprisePrice", { price: usd(ENTERPRISE.fromUsd), regular: usd(ENTERPRISE.regularFromUsd) }),
    ],
    row(t("rows.projects"), (p) => int(p.maxProjects!)),
    row(t("rows.databaseSize"), (p) => gb(p.databaseGb!)),
    row(t("rows.fileStorage"), (p) => gb(p.fileStorageGb!)),
    row(t("rows.members"), (p) => int(p.maxTeamMembers!)),
    row(t("rows.bandwidth"), (p) => gb(p.egressGbPerMonth!)),
    row(t("rows.apiRequests"), (p) => int(p.apiRequestsPerMonth!)),
    row(t("rows.activeUsers"), (p) => (p.monthlyActiveUsers === null ? t("values.noLimit") : int(p.monthlyActiveUsers))),
    [t("rows.backups"), included, included, included],
    [t("rows.support"), "—", "—", t("values.priority")],
    [t("rows.compute"), t("values.shared"), t("values.shared"), t("values.shared")],
    [t("rows.embeddings"), "—", embeddings, embeddings],
  ];
}
