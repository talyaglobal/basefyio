import { companyRows, type CompanyDetails } from "@/lib/company";
import { cx } from "@/ui/cx";

/**
 * The company details, printed from `COMPANY` (src/lib/company.ts). Renders nothing until at least
 * one field is filled, so a page never shows an empty block or an invented fact.
 */
export function CompanyBlock({
  company,
  className,
}: {
  company?: CompanyDetails;
  className?: string;
}) {
  const rows = companyRows(company);
  if (rows.length === 0) return null;
  return (
    <dl className={cx("grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body-sm text-muted-foreground", className)}>
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="font-medium text-foreground">{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
