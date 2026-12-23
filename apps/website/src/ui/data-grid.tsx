import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cx } from "./cx";

export interface DataGridColumn {
  name: string;
  /** The column's SQL type, shown after the name in the header: "uuid", "text", "bool", "timestamptz". */
  type: string;
  /** Mono cells (ids, timestamps, numbers). */
  mono?: boolean;
  /** Right-aligned, tabular figures. */
  numeric?: boolean;
}

export interface DataGridProps {
  /** Names the grid for screen readers ("todos, sample rows"); not shown. */
  label: string;
  columns: DataGridColumn[];
  /** Cell values, already formatted. Sample rows must be obviously sample data. */
  rows: ReactNode[][];
  /** Row numbers in a narrow first column, like the table editor. Default true. */
  rowNumbers?: boolean;
  /** The one selected cell: a 2px gold ring with a corner handle (the "live" mark of the view). */
  selected?: { row: number; column: number };
  className?: string;
}

/**
 * A product data grid, as the table editor draws one: typed column headers on the subtle ground,
 * hairlines between every row and column, 32px rows at 13/20, no outer frame (the Window is the
 * frame). Scrolls sideways inside its parent; nothing wraps.
 */
export function DataGrid({ label, columns, rows, rowNumbers = true, selected, className }: DataGridProps) {
  const t = useTranslations("ui.dataGrid");
  return (
    <div className={cx("min-w-0 overflow-x-auto", className)}>
      <table aria-label={label} className="w-full border-collapse whitespace-nowrap text-left text-body-sm">
        <thead>
          <tr className="h-8 border-b border-border bg-subtle">
            {rowNumbers ? <th scope="col" className="w-10 border-r border-border px-2" aria-label={t("row")} /> : null}
            {columns.map((column) => (
              <th
                key={column.name}
                scope="col"
                className={cx("border-r border-border px-3 font-medium text-foreground last:border-r-0", column.numeric && "text-right")}
              >
                {column.name} <span className="font-bf-mono font-normal text-faint">{column.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className="h-8 border-b border-border last:border-b-0">
              {rowNumbers ? (
                <td className="border-r border-border px-2 text-right font-bf-mono text-caption font-normal text-faint">{r + 1}</td>
              ) : null}
              {row.map((cell, c) => {
                const column = columns[c];
                const isSelected = selected?.row === r && selected?.column === c;
                return (
                  <td
                    key={c}
                    aria-selected={isSelected || undefined}
                    className={cx(
                      "relative border-r border-border px-3 text-foreground last:border-r-0",
                      column?.mono && "font-bf-mono text-muted-foreground",
                      column?.numeric && "text-right tabular-nums",
                      isSelected && "outline outline-2 -outline-offset-2 outline-gold",
                    )}
                  >
                    {cell}
                    {isSelected ? (
                      <span aria-hidden="true" className="absolute -bottom-[3px] -right-[3px] size-1.5 bg-gold ring-1 ring-background" />
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
