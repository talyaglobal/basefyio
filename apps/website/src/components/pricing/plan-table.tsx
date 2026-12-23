import { useLocale, useTranslations } from "next-intl";
import { planTableRows, type PlansReading } from "@/lib/platform-data";
import { getPublicApiUrl } from "@/lib/site-url";
import { TableFrame } from "@/components/pricing/table-frame";
import { cx } from "@/ui/cx";
import { TBody, THead, Td, Th, Tr } from "@/ui/table";

/** The address the plans are read from, for the source line. */
export function plansSourceHref(): string {
  return `${getPublicApiUrl()}/api/billing/plans`;
}

/**
 * The plans as the live endpoint serves them: a row per limit, a column per plan. The source
 * line names the endpoint and the time it was read. The Pro column is picked out with the brand
 * tint (no claim attached). From sm the first column stays in view while the table scrolls
 * sideways; on a phone it scrolls with the rest, or it would cover the values. Callers render their own one-sentence fallback when there is no reading.
 */
export function PlanTable({
  reading,
  caption,
}: {
  reading: PlansReading;
  caption?: string;
}) {
  const t = useTranslations("pricing.table");
  const pricing = useTranslations("pricing");
  const { plans, readAt } = reading;
  const rows = planTableRows(plans, pricing, useLocale());
  const pro = (name: string) => name === "pro";
  return (
    <TableFrame
      caption={caption ?? t("title")}
      minWidth="min-w-[34rem]"
      source={{ label: "GET /api/billing/plans", href: plansSourceHref() }}
      sourceDate={readAt}
    >
      <THead>
        <Tr>
          <Th className="sticky left-0 z-10 !bg-subtle max-sm:-left-full">
            <span className="sr-only">{t("limitColumn")}</span>
          </Th>
          {plans.map((p) => (
            <Th
              key={p.id}
              numeric
              className={cx(
                "font-semibold",
                pro(p.name)
                  ? "!bg-brand-subtle-strong !text-brand-text"
                  : "!bg-subtle",
              )}
            >
              {p.displayName}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.label}>
            <Th
              scope="row"
              className="sticky left-0 z-10 whitespace-nowrap bg-background max-sm:-left-full"
            >
              {/* On a phone a label longer than 15rem wraps, so this column cannot fill the frame. */}
              <span className="max-sm:block max-sm:w-max max-sm:max-w-[15rem] max-sm:whitespace-normal">{row.label}</span>
            </Th>
            {row.cells.map((cell, i) => (
              <Td
                key={plans[i].id}
                numeric
                className={cx(pro(plans[i].name) && "bg-brand-subtle/50")}
              >
                {cell === "\u2014" ? (
                  <>
                    <span aria-hidden="true" className="text-faint">
                      {"\u2014"}
                    </span>
                    <span className="sr-only">{t("notIncluded")}</span>
                  </>
                ) : (
                  cell
                )}
              </Td>
            ))}
          </Tr>
        ))}
      </TBody>
    </TableFrame>
  );
}
