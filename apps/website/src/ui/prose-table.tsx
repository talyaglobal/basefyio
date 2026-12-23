import { getLocale, getTranslations } from "next-intl/server";
import type { HTMLAttributes, ReactNode } from "react";
import { currentBodyLanguage } from "@/lib/i18n/server";
import { frameText } from "@/lib/i18n/text-language";

/**
 * A table written in Markdown (a blog post, a guide): the same ruled look as Table, with no
 * caption and no source line. Wide tables scroll sideways inside a focusable region.
 */
export async function ProseTable({ children, ...rest }: { children?: ReactNode } & HTMLAttributes<HTMLTableElement>) {
  const [t, locale, body] = await Promise.all([getTranslations("ui"), getLocale(), currentBodyLanguage()]);
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border border-border" role="region" aria-label={t("proseTable")} tabIndex={0} {...(body.lang ? frameText(locale) : null)}>
      <table
        className="w-full border-collapse text-left text-body [&_tr:last-child_:is(td,th)]:border-b-0 [&_:is(td,th)]:border-b [&_:is(td,th)]:border-border [&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_td]:align-top [&_th]:font-medium [&_th]:text-muted-foreground [&_thead_th]:bg-brand-subtle [&_thead_th]:text-foreground"
        {...body}
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}
