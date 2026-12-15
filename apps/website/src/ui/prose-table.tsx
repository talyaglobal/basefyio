import type { HTMLAttributes, ReactNode } from "react";

/**
 * A table written in Markdown (a blog post, a guide): the same ruled look as Table, with no
 * caption and no source line. Wide tables scroll sideways inside a focusable region.
 */
export function ProseTable({ children, ...rest }: { children?: ReactNode } & HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="max-w-full overflow-x-auto" role="region" aria-label="Table" tabIndex={0}>
      <table
        className="w-full border-collapse border-t-[1.5px] border-foreground text-left text-body [&_:is(td,th)]:border-b [&_:is(td,th)]:border-border [&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_:is(td,th):first-child]:pl-0 [&_:is(td,th):last-child]:pr-0 [&_td]:align-top [&_th]:font-medium [&_th]:text-muted-foreground"
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}
