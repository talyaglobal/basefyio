import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cx, requireText } from "./cx";
import { getLocale } from "@basefyio/i18n";
import { Link } from "./link";
import { SourceLine, type Source } from "./source-line";

/** A Fact's source must link somewhere the reader can check. */
export interface FactSource extends Source {
  href: string;
}

export interface FactProps {
  /** The number or claim. Numbers are grouped in the reader's format (50,000). */
  value: number | string;
  /** Every number has its unit: "GB", "ms", "requests a month", "%". */
  unit?: string;
  /** Block layout only: what the number measures, in a short phrase. */
  label?: ReactNode;
  /** Required. Missing, or with an empty label or href, it throws during rendering. */
  source: FactSource;
  /** ISO date of the reading. */
  date?: string;
  /** "inline" sits in a sentence with a small source link; "block" stands alone with a source line. */
  layout?: "inline" | "block";
  className?: string;
}

function formatValue(value: number | string, locale: string): string {
  return typeof value === "number" ? value.toLocaleString(getLocale(locale)?.intl ?? locale) : value;
}

/**
 * A number or claim with its unit and where it comes from. The source is a required prop and
 * is checked again at render time, so a page with an unsourced Fact fails its static build.
 */
export function Fact({ value, unit, label, source, date, layout = "inline", className }: FactProps) {
  const t = useTranslations("ui.fact");
  const locale = useLocale();
  if (!source) throw new Error("basefyio ui: Fact needs a source.");
  const sourceLabel = requireText(source.label, "Fact source.label");
  const href = requireText(source.href, "Fact source.href");
  const shown = formatValue(value, locale);

  if (layout === "inline") {
    return (
      <span className={className}>
        <data value={String(value)}>{shown}</data>
        {unit ? ` ${unit}` : null}{" "}
        <Link href={href} className="text-body-sm" title={sourceLabel} aria-label={t("sourceNamed", { source: sourceLabel })}>
          {t("source")}
        </Link>
      </span>
    );
  }

  return (
    <div className={cx("flex flex-col gap-1", className)}>
      <p className="text-site-h2 font-semibold text-foreground">
        <data value={String(value)}>{shown}</data>
        {unit ? <span className="text-title font-medium text-muted-foreground"> {unit}</span> : null}
      </p>
      {label ? <p className="text-body text-foreground">{label}</p> : null}
      <SourceLine source={{ label: sourceLabel, href }} date={date} dateLabel="Read" />
    </div>
  );
}
