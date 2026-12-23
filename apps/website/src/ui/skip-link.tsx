import { useTranslations } from "next-intl";
import { cx } from "./cx";

export interface SkipLinkProps {
  /** The id of the main content element, without "#". Default "main". */
  target?: string;
  /** Default "Skip to content" (ui.skipLink). */
  label?: string;
  className?: string;
}

/**
 * The first focusable element of a page. Invisible until focused, then a plain ink-on-paper
 * link in the top-left corner above everything.
 */
export function SkipLink({ target = "main", label, className }: SkipLinkProps) {
  const t = useTranslations("ui");
  return (
    <a
      href={`#${target}`}
      className={cx(
        "sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[6px] focus:border focus:border-input focus:bg-background focus:px-3 focus:py-1.5 focus:text-body focus:text-foreground",
        className,
      )}
    >
      {label ?? t("skipLink")}
    </a>
  );
}
