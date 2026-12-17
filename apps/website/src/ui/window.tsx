import type { ElementType, HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * app:      a product screen (the table editor): chrome strip on the subtle ground, body on the page ground.
 * code:     a code pane: the same chrome, body on the page ground.
 * terminal: always the dark theme, in either page theme: a shell, a log, an install command.
 */
export type WindowTone = "app" | "code" | "terminal";

export interface WindowProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** The strip's title: a file name, a page of the product ("todos · Table editor"). */
  title?: ReactNode;
  /** Tabs in the strip, in place of the title (file tabs, the product's own tabs). */
  tabs?: ReactNode;
  /** Controls at the right end of the strip: a language label, a copy button, a status chip. */
  toolbar?: ReactNode;
  tone?: WindowTone;
  /** Without a strip: only the framed body. */
  bare?: boolean;
  /** For a window that sits inside a card: a hairline border instead of the cast shadow. */
  flat?: boolean;
  as?: ElementType;
  /** Classes for the body (padding, height, overflow). The body has none of its own. */
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * A product window: the frame every product visual sits in (the table editor, a code exchange, a
 * terminal). 12px corners, the window shadow (hairline ring plus a layered cast), a 40px strip
 * with a hairline under it. No traffic-light dots, no fake address bar. Its content is real: real
 * SDK calls, real SQL, real limits.
 *
 * The focus ring inside is cobalt again, so a window on the stage keeps the page's ring.
 */
export function Window({
  title,
  tabs,
  toolbar,
  tone = "app",
  bare = false,
  flat = false,
  as: Tag = "div",
  className,
  bodyClassName,
  children,
  ...rest
}: WindowProps) {
  const terminal = tone === "terminal";
  return (
    <Tag
      {...(terminal ? { "data-theme": "dark" } : null)}
      className={cx(
        "flex min-w-0 flex-col overflow-hidden rounded-lg bg-background text-foreground",
        flat ? "border border-border" : "shadow-window",
        terminal ? "bf-scope" : "[--ring:var(--brand-text)]",
        className,
      )}
      {...rest}
    >
      {bare ? null : (
        <div className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-subtle pl-4 pr-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
            {tabs ?? (title ? <span className="truncate text-body-sm font-medium text-muted-foreground">{title}</span> : null)}
          </div>
          {toolbar ? <div className="flex shrink-0 items-center gap-1">{toolbar}</div> : null}
        </div>
      )}
      <div className={cx("min-h-0 min-w-0 flex-1", bodyClassName)}>{children}</div>
    </Tag>
  );
}
