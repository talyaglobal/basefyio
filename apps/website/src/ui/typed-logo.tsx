import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import { WordmarkPath } from "./wordmark-path";
import css from "./typed-logo.module.css";

/*
 * The logo for headers: the b and an underscore at rest; on hover or focus the name is typed out
 * after the b, like on a keyboard (typed-logo.module.css). Same wordmark path as Logo, one colour
 * (currentColor). Touch screens and reduced motion show the whole name. The accessible name is
 * always the full "basefyio".
 */
const RATIO = 3926.45 / 961.52;

export interface TypedLogoProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Shown after the name once it is typed out (a release-stage badge, when there is one); hidden while only "b_" shows. */
  trailing?: ReactNode;
  /** Rendered height in px (minimum 12). */
  height?: number;
  title?: string;
}

export function TypedLogo({ height = 20, title = "basefyio", trailing, className, style, ...rest }: TypedLogoProps) {
  const h = Math.max(height, 12);
  const a11y = title ? { role: "img", "aria-label": title } : { "aria-hidden": true as const };
  return (
    <span
      className={cx(css.root, trailing ? css.rootTrail : undefined, className)}
      style={{ "--h": `${h}px`, ...style } as CSSProperties}
      {...a11y}
      {...rest}
    >
      <span className={css.clip} aria-hidden="true">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 3926.45 961.52"
          width={Math.round(h * RATIO * 100) / 100}
          height={h}
          fill="currentColor"
          focusable="false"
        >
          <WordmarkPath />
        </svg>
      </span>
      <span className={css.caret} aria-hidden="true" />
      {trailing ? <span className={css.trail} aria-hidden="true">{trailing}</span> : null}
    </span>
  );
}
