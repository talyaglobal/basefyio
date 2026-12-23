import { useId, type HTMLAttributes, type ReactNode, type TdHTMLAttributes, type ThHTMLAttributes } from "react";
import { cx } from "./cx";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { SourceLine, type Source, type SourceDateLabel } from "./source-line";

/**
 * compact: 13/20, 32px rows. Data and reference tables.
 * default: 14/20, 36px rows. Lists of things.
 * prose:   16/26, top-aligned. Tables inside long text.
 */
export type TableDensity = "compact" | "default" | "prose";

const DENSITY: Record<TableDensity, string> = {
  compact: "text-body-sm [&_td]:py-1.5 [&_th]:py-1.5",
  default: "text-body [&_td]:py-2 [&_th]:py-2",
  prose: "min-w-[34rem] text-prose [&_td]:py-2.5 [&_th]:py-2.5 [&_td]:align-top",
};

export interface TableProps extends Omit<HTMLAttributes<HTMLTableElement>, "children"> {
  /** What the table lists. Shown above the top rule and used as the name of the scroll region. */
  caption: ReactNode;
  /** The language of the caption, when it is record text without a translation. */
  captionLanguage?: TextLanguage;
  density?: TableDensity;
  /** A source line under the table. Required in practice for any table of figures. */
  source?: Source;
  sourceDate?: string;
  /** What happened on the source date; default "As of". */
  sourceDateLabel?: SourceDateLabel;
  children: ReactNode;
}

/**
 * A ruled table: a 1.5px cobalt rule on top, a brand-tinted header row, hairlines between rows,
 * no vertical rules, no zebra stripes, square corners. Every cell has the same 12px side padding,
 * so the header text and the body text line up inside the tint. Wide tables scroll sideways
 * inside a focusable region instead of breaking the page.
 */
export function Table({ caption, captionLanguage, density = "default", source, sourceDate, sourceDateLabel, className, children, ...rest }: TableProps) {
  const captionId = useId();
  return (
    <figure className="flex flex-col gap-2">
      <div className="relative overflow-x-auto" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table
          className={cx(
            "w-full border-collapse border-t-[1.5px] border-primary text-left",
            "[&_:is(td,th)]:px-3",
            DENSITY[density],
            className,
          )}
          {...rest}
        >
          <caption id={captionId} className="caption-top pb-2 text-left text-body-sm font-medium text-foreground" {...captionLanguage}>
            {caption}
          </caption>
          {children}
        </table>
      </div>
      {source ? <SourceLine source={source} date={sourceDate} dateLabel={sourceDateLabel} /> : null}
    </figure>
  );
}

export function THead({ className, children, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cx("[&>tr>th]:border-b [&>tr>th]:border-border-strong [&>tr>th]:bg-brand-subtle [&>tr>th]:text-foreground", className)}
      {...rest}
    >
      {children}
    </thead>
  );
}

export function TBody({ className, children, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <tbody className={className} {...rest}>
      {children}
    </tbody>
  );
}

export function Tr({ className, children, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr className={cx("[&>*]:border-b [&>*]:border-border", className)} {...rest}>
      {children}
    </tr>
  );
}

export interface ThProps extends ThHTMLAttributes<HTMLTableCellElement> {
  /** Right-aligned, for a column of numbers. */
  numeric?: boolean;
}

/** A header cell. In <thead> it is a column header; in a body row, pass scope="row". */
export function Th({ numeric, scope, className, children, ...rest }: ThProps) {
  return (
    <th
      scope={scope ?? "col"}
      className={cx("font-medium", scope === "row" ? "text-foreground" : "text-muted-foreground", numeric ? "text-right" : "text-left", className)}
      {...rest}
    >
      {children}
    </th>
  );
}

export interface TdProps extends TdHTMLAttributes<HTMLTableCellElement> {
  /** Right-aligned with tabular numerals, for a column of numbers. */
  numeric?: boolean;
  /** Mono, for IDs, keys, paths and other machine values. */
  mono?: boolean;
}

export function Td({ numeric, mono, className, children, ...rest }: TdProps) {
  return (
    <td
      className={cx(
        "text-foreground",
        numeric && "whitespace-nowrap text-right tabular-nums",
        mono && "font-bf-mono",
        className,
      )}
      {...rest}
    >
      {children}
    </td>
  );
}
