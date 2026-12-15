import { useId, type ElementType, type HTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx";

export interface StageProps extends HTMLAttributes<HTMLElement> {
  /** The element to render. Default div; a section when the stage is a page band. */
  as?: ElementType;
  /** Draw the grid (default). Off for a stage that carries dense text. */
  grid?: boolean;
  children: ReactNode;
}

/**
 * The stage: the one saturated cobalt panel of a page (the hero visual, the closing band). A fine
 * grid of 24px cells is drawn in stage-line with an inline SVG pattern (never a CSS gradient), so
 * it follows the theme. 12px corners; anything that runs past the bottom edge is cropped, which
 * is how a product window sits on it.
 *
 * Inside, text is stage-foreground (secondary: text-stage-muted) and the focus ring turns light so
 * it reads on the cobalt; a Window placed on the stage switches the ring back to cobalt for its
 * own controls. Buttons on the stage use the inverse and inverse-ghost variants.
 */
export function Stage({ as: Tag = "div", grid = true, className, children, ...rest }: StageProps) {
  const id = `stage-grid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <Tag
      className={cx(
        "relative isolate overflow-hidden rounded-lg bg-stage text-stage-foreground [--ring:var(--stage-foreground)]",
        className,
      )}
      {...rest}
    >
      {grid ? (
        <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 -z-10 size-full text-stage-line">
          <defs>
            <pattern id={id} width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M24 .5H.5V24" fill="none" stroke="currentColor" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${id})`} />
        </svg>
      ) : null}
      {children}
    </Tag>
  );
}
