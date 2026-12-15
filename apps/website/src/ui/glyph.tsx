import type { SVGProps } from "react";
import { cx } from "./cx";
import { COMPANY_GLYPHS } from "./glyphs/company";
import { DEVELOPER_GLYPHS } from "./glyphs/developers";
import { PLATFORM_GLYPHS } from "./glyphs/platform";

/*
 * The basefyio glyph family: two-tone icons drawn for basefyio's own objects. They replace stock
 * icons wherever the icon carries meaning (menus, capability cells, careers); stock lucide icons
 * stay only for chrome (chevron, close, copy, check, external).
 *
 * Drawing rules (every glyph follows all of them; /design shows the contact sheet):
 * - 24×24 view box; no ink closer than 2.5px to the edge; currentColor strokes, 1.5 wide, round
 *   caps and joins, no fill.
 * - Exactly one tone shape, drawn first: an 18% fill of currentColor, no stroke. It marks the
 *   subject (the header row of the table, the object in the bucket, the restore point).
 * - At most one solid dot (r 1.25) for a live thing.
 * - Rectangles: rx 2.5, or 1.5 when a side is below 8px. Straight lines on whole or half pixels.
 * - At most six drawing elements, no text characters, no perspective except the cube.
 *
 * Frameless (owner, v5.6.6): never put a glyph in a tinted tile, square or circle.
 */

export const GLYPHS = { ...PLATFORM_GLYPHS, ...DEVELOPER_GLYPHS, ...COMPANY_GLYPHS };

export type GlyphName = keyof typeof GLYPHS;

/** Every glyph name, in sheet order (platform, developers, resources and company). */
export const GLYPH_NAMES = Object.keys(GLYPHS) as GlyphName[];

export interface GlyphProps extends Omit<SVGProps<SVGSVGElement>, "children" | "width" | "height" | "viewBox"> {
  name: GlyphName;
  /** Rendered size in px: 24 in menus and cells, 20 in compact lists, 16 inline. Default 24. */
  size?: number;
  /**
   * Accessible name. Without it the glyph is decorative (aria-hidden), which is right whenever a
   * visible label sits next to it.
   */
  title?: string;
}

/**
 * One glyph. Colour comes from currentColor: `text-brand-text` in menus and cells,
 * `text-stage-foreground` on the stage.
 */
export function Glyph({ name, size = 24, title, className, ...rest }: GlyphProps) {
  const a11y = title ? { role: "img" as const, "aria-label": title } : { "aria-hidden": true as const };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      data-glyph={name}
      className={cx("inline-block shrink-0", className)}
      {...a11y}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {GLYPHS[name]}
    </svg>
  );
}

const GITHUB_PATH =
  "M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z";

export interface GithubMarkProps extends Omit<SVGProps<SVGSVGElement>, "children" | "width" | "height" | "viewBox"> {
  /** Rendered size in px. Default 20. */
  size?: number;
  /** Accessible name; omit when a visible "GitHub" label sits next to it. */
  title?: string;
}

/**
 * GitHub's own mark, one solid path in currentColor, unchanged (its brand rules forbid redrawing
 * it). Not part of the glyph family: it has no tone and no stroke.
 */
export function GithubMark({ size = 20, title, className, ...rest }: GithubMarkProps) {
  const a11y = title ? { role: "img" as const, "aria-label": title } : { "aria-hidden": true as const };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      focusable="false"
      className={cx("inline-block shrink-0", className)}
      {...a11y}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d={GITHUB_PATH} />
    </svg>
  );
}
