import { getHeadTranslations } from "@/i18n/head-translations";
import { companyRows, type CompanyDetails } from "@/lib/company";
import { cx } from "@/ui/cx";

/**
 * The company details, printed from `COMPANY` (src/lib/company.ts). Renders nothing until at least
 * one field is filled, so a page never shows an empty block or an invented fact.
 */
export async function CompanyBlock({
  company,
  className,
}: {
  company?: CompanyDetails;
  className?: string;
}) {
  const rows = companyRows(company);
  if (rows.length === 0) return null;
  // In the language of the legal text around it.
  const t = await getHeadTranslations("legal.company");
  return (
    <dl className={cx("grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body-sm text-muted-foreground", className)}>
      {rows.map((row) => (
        <div key={row.field} className="contents">
          <dt className="font-medium text-foreground">{t(row.field)}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
