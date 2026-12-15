import { useId } from "react";
import { Glyph, type GlyphName } from "@/ui/glyph";
import { Logo } from "@/ui/logo";
import { cx } from "@/ui/cx";

export type CoverTone = "stage" | "navy" | "tint";

/** Cover tones in turn, so a row of posts reads as cobalt, navy and pale cobalt, never one flat block. */
export const COVER_TONES: CoverTone[] = ["stage", "navy", "tint"];

const TONE: Record<CoverTone, { ground: string; text: string; muted: string; line: string }> = {
  stage: { ground: "bg-stage", text: "text-stage-foreground", muted: "text-stage-muted", line: "text-stage-line" },
  navy: { ground: "bg-surface-navy", text: "text-surface-navy-foreground", muted: "text-surface-navy-muted", line: "text-surface-navy-border" },
  tint: { ground: "bg-brand-subtle dark:bg-subtle", text: "text-foreground", muted: "text-muted-foreground", line: "text-brand-border" },
};

/**
 * A 1200:630 cover drawn in code from the post's title: a flat ground, the stage's 24px grid in an
 * inline SVG pattern, the title, a glyph for its topic and the wordmark. Nothing is fetched; it has
 * the proportions of the share image. Decorative: the card's own heading names the post.
 */
export function PostCover({
  title,
  topic,
  glyph = "blog",
  tone = "stage",
  large = false,
  className,
}: {
  title: string;
  topic?: string;
  glyph?: GlyphName;
  tone?: CoverTone;
  large?: boolean;
  className?: string;
}) {
  const t = TONE[tone];
  const id = `cover-grid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <div
      aria-hidden="true"
      className={cx(
        "relative isolate flex aspect-[1200/630] flex-col justify-between overflow-hidden rounded-lg p-5 md:p-6",
        large && "md:p-10",
        t.ground,
        t.text,
        className,
      )}
    >
      <svg aria-hidden="true" focusable="false" className={cx("pointer-events-none absolute inset-0 -z-10 size-full", t.line)}>
        <defs>
          <pattern id={id} width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M24 .5H.5V24" fill="none" stroke="currentColor" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${id})`} />
      </svg>
      <div className={cx("flex items-center gap-2 text-body-sm font-medium", t.muted)}>
        <Glyph name={glyph} size={large ? 24 : 20} />
        {topic ? <span>{topic}</span> : null}
      </div>
      <p
        className={cx(
          "line-clamp-4 max-w-[28ch] text-balance font-display font-semibold",
          large ? "text-title md:text-site-h2 lg:text-site-h2-lg" : "text-title-sm md:text-title",
        )}
      >
        {title}
      </p>
      <Logo height={14} title="" className={t.muted} />
    </div>
  );
}
