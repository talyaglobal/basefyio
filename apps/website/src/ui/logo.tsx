import type { SVGProps } from "react";
import { cx } from "./cx";
import { WordmarkPath } from "./wordmark-path";

/*
 * The basefyio logo, inlined from packages/ui/logo (wordmark.svg, mark.svg; regenerate there,
 * then copy the path data here and to wordmark-path.tsx). One colour: it takes currentColor. The site header sets it in
 * navy ink (the light ink in dark), the navy footer in the light surface
 * text. Never a tone colour (success, warning, danger), never a gradient.
 *
 * There is no mark-plus-wordmark lockup (packages/ui/logo/README.md): use the wordmark, or the
 * mark where there is no room for the name, never both side by side.
 */

const MARK_PATH =
  "M12.83 25.34Q11.31 25.34 10.01 24.61Q8.71 23.88 7.96 22.21L8.12 22.15V25H5V5H8.3V13.53L8.07 13.32Q8.75 11.74 10.04 11Q11.33 10.26 12.87 10.26Q14.67 10.26 16 11.17Q17.32 12.08 18.06 13.77Q18.79 15.47 18.79 17.82Q18.79 20.17 18.05 21.85Q17.31 23.54 15.97 24.44Q14.64 25.34 12.83 25.34ZM11.73 22.77Q13.31 22.77 14.28 21.45Q15.25 20.14 15.25 17.75Q15.25 15.41 14.31 14.12Q13.37 12.83 11.75 12.83Q10.76 12.83 9.94 13.35Q9.12 13.88 8.64 14.98Q8.16 16.08 8.16 17.77Q8.16 20.28 9.2 21.53Q10.23 22.77 11.73 22.77Z";

/** Fills the empty wedge between the stem and the bowl just above the rule (build_logo.py NOTCH_FILL). */

/** Wordmark view box 0 0 3926.45 961.52; the baseline is at 80.2% of the height. */
const WORDMARK_RATIO = 3926.45 / 961.52;
const WORDMARK_DESCENT = 1 - 771.09 / 961.52;

/** Smallest sizes the logo README allows, in px of height. */
export const LOGO_MIN_HEIGHT = { wordmark: 12, mark: 16 } as const;

export type LogoVariant = keyof typeof LOGO_MIN_HEIGHT;

export interface LogoProps extends Omit<SVGProps<SVGSVGElement>, "children" | "height" | "width" | "viewBox"> {
  /** "wordmark" (default) wherever the name is shown; "mark" only where there is no room for it. */
  variant?: LogoVariant;
  /** Rendered height in px. Values below the minimum (wordmark 12, mark 16) are raised to it. */
  height?: number;
  /** Accessible name. Pass an empty string when visible text next to the logo already names it. */
  title?: string;
  /** Wordmark only: sit on the baseline of the surrounding text instead of the line box bottom. */
  alignBaseline?: boolean;
}

export function Logo({
  variant = "wordmark",
  height,
  title = "basefyio",
  alignBaseline = false,
  className,
  style,
  ...rest
}: LogoProps) {
  const h = Math.max(height ?? (variant === "wordmark" ? 20 : 24), LOGO_MIN_HEIGHT[variant]);
  const a11y = title ? { role: "img", "aria-label": title } : { "aria-hidden": true as const };

  if (variant === "mark") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="3.85 3.9 24.6 24.6"
        width={h}
        height={h}
        fill="currentColor"
        focusable="false"
        className={cx("inline-block shrink-0", className)}
        style={style}
        {...a11y}
        {...rest}
      >
        <path d={MARK_PATH} />
        <rect x="19.5" y="25.6" width="8.2" height="2.4" />
      </svg>
    );
  }

  const width = Math.round(h * WORDMARK_RATIO * 100) / 100;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 3926.45 961.52"
      width={width}
      height={h}
      fill="currentColor"
      focusable="false"
      className={cx("inline-block shrink-0", className)}
      style={alignBaseline ? { verticalAlign: `-${Math.round(h * WORDMARK_DESCENT * 100) / 100}px`, ...style } : style}
      {...a11y}
      {...rest}
    >
      <WordmarkPath />
    </svg>
  );
}
