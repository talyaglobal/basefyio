import { planTableRows, type PlansReading } from "@/lib/platform-data";
import { getPublicApiUrl } from "@/lib/site-url";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";

/** The address the plans are read from, for the source line. */
export function plansSourceHref(): string {
  return `${getPublicApiUrl()}/api/billing/plans`;
}

/**
 * The plans as the live endpoint serves them: a row per limit, a column per plan. The source
 * line names the endpoint and the time it was read. The Pro column's header carries the brand
 * fill: the middle plan, picked out so the eye has a place to start (no claim attached). Callers render their own one-sentence
 * fallback when there is no reading.
 */
export function PlanTable({ reading, caption = "Plans and their limits" }: { reading: PlansReading; caption?: string }) {
  const { plans, readAt } = reading;
  const rows = planTableRows(plans);
  return (
    <Table
      caption={caption}
      density="default"
      source={{ label: "GET /api/billing/plans", href: plansSourceHref() }}
      sourceDate={readAt}
    >
      <THead>
        <Tr>
          <Th>
            <span className="sr-only">Limit</span>
          </Th>
          {plans.map((p) => (
            <Th key={p.id} numeric className={p.name === "pro" ? "!bg-brand-subtle-strong !text-brand-text" : undefined}>
              {p.displayName}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.label}>
            <Th scope="row">{row.label}</Th>
            {row.cells.map((cell, i) => (
              <Td key={plans[i].id} numeric>
                {cell}
              </Td>
            ))}
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
