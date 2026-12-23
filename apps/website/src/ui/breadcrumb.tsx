import { useTranslations } from "next-intl";
import { cx } from "./cx";
import { Link } from "./link";

export interface BreadcrumbItem {
  label: string;
  /** Omit on the last item: it is the current page. */
  href?: string;
  /** For a label in another language than the page: set on the element that holds it. */
  lang?: string;
  dir?: "ltr";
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
    <nav aria-label={t("label")} className={cx("text-body-sm", className)}>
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
                <Link href={item.href} lang={item.lang} dir={item.dir}>
                  {item.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className="text-foreground" lang={item.lang} dir={item.dir}>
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
