import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { getLocale } from "@basefyio/i18n";
import { Link } from "./link";
import type { Source } from "./source-line";
import { Table, TBody, THead, Td, Th, Tr } from "./table";

export interface LimitRow {
  kind: "limit";
  /** The concrete capability: "Database size", "Monthly active users". */
  capability: string;
  /** A number is grouped in the reader's format. */
  value: number | string;
  /** Required unit; pass "" only for a count of things whose name is the capability ("Projects"). */
  unit: string;
  /** The plan the limit belongs to: "Free", "Pro", "Enterprise". */
  plan: string;
  /** The docs page that explains it. */
  docsHref: string;
}

export interface NotIncludedRow {
  kind: "not-included";
  /** What the product does not have. Listed as given, with no commentary. */
  items: string[];
}

export type LimitsTableRow = LimitRow | NotIncludedRow;

export interface LimitsTableProps {
  caption: ReactNode;
  rows: LimitsTableRow[];
  /** Required: where the limits were read (the plans endpoint, a docs page). */
  source: Source;
  sourceDate?: string;
}

function formatValue(value: number | string, locale: string): string {
  return typeof value === "number" ? value.toLocaleString(getLocale(locale)?.intl ?? locale) : value;
}

/**
 * Capability, limit with its unit, plan, docs link. A "not included" row lists what does not
 * exist, plainly, in the same table: the reader learns the edges of the product in one place.
 * Capability names never wrap, so that column is never squeezed by the long "not included" list.
 */
export function LimitsTable({ caption, rows, source, sourceDate }: LimitsTableProps) {
  const t = useTranslations("ui.limitsTable");
  const locale = useLocale();
  return (
    <Table caption={caption} density="compact" source={source} sourceDate={sourceDate}>
      <THead>
        <Tr>
          <Th className="whitespace-nowrap">{t("capability")}</Th>
          <Th numeric>{t("limit")}</Th>
          <Th>{t("plan")}</Th>
          <Th>{t("docs")}</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row, i) =>
          row.kind === "limit" ? (
            <Tr key={`${row.capability}-${row.plan}`}>
              <Th scope="row" className="whitespace-nowrap">
                {row.capability}
              </Th>
              <Td numeric>
                {formatValue(row.value, locale)}
                {row.unit ? ` ${row.unit}` : null}
              </Td>
              <Td className="whitespace-nowrap">{row.plan}</Td>
              <Td>
                <Link href={row.docsHref} variant="quiet" aria-label={t("docsLinkFor", { capability: row.capability })}>
                  {t("docsLink")}
                </Link>
              </Td>
            </Tr>
          ) : (
            <Tr key={`not-included-${i}`}>
              <Th scope="row" className="whitespace-nowrap">
                {t("notIncluded")}
              </Th>
              <Td colSpan={3}>{row.items.join(", ")}</Td>
            </Tr>
          ),
        )}
      </TBody>
    </Table>
  );
}
