import { useLocale, useTranslations } from "next-intl";
import { frameText, type TextLanguage } from "@/lib/i18n/text-language";
import { cx } from "./cx";
import { Link } from "./link";

export interface BreadcrumbItem {
  label: string;
  /** Omit on the last item: it is the current page. */
  href?: string;
  /** The language of the label, when it is not in the language of the page: a title without a translation, text delivered by an API. */
  language?: TextLanguage;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

/**
 * The path to the current page: "Docs / Database / Row Level Security". Ancestors are cobalt
 * links like any other; the last item is plain text with aria-current="page". Separators are a faint slash, hidden
 * from screen readers.
 */
export function Breadcrumb({ items, className }: BreadcrumbProps) {
  const t = useTranslations("ui.breadcrumb");
  return (
    <nav aria-label={t("label")} className={cx("text-body-sm", className)} {...frameText(useLocale())}>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            // The separator sits inside the item, hidden from screen readers, so the list has
            // exactly one item per level.
            <li key={`${item.label}-${i}`} className="flex items-center gap-x-1.5">
              {i > 0 ? (
                <span aria-hidden="true" className="text-faint">
                  /
                </span>
              ) : null}
              {item.href && !last ? (
                <Link href={item.href} {...item.language}>
                  {item.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className="text-foreground" {...item.language}>
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
