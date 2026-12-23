import { useTranslations } from "next-intl";
import type { HTMLAttributes, ReactNode } from "react";

/**
 * A table written in Markdown (a blog post, a guide): the same ruled look as Table, with no
 * caption and no source line. Wide tables scroll sideways inside a focusable region.
 */
export function ProseTable({ children, ...rest }: { children?: ReactNode } & HTMLAttributes<HTMLTableElement>) {
  const t = useTranslations("ui");
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border border-border" role="region" aria-label={t("proseTable")} tabIndex={0}>
      <table
        className="w-full border-collapse text-left text-body [&_tr:last-child_:is(td,th)]:border-b-0 [&_:is(td,th)]:border-b [&_:is(td,th)]:border-border [&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_td]:align-top [&_th]:font-medium [&_th]:text-muted-foreground [&_thead_th]:bg-brand-subtle [&_thead_th]:text-foreground"
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}
