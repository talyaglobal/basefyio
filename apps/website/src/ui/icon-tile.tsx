import type { LucideIcon } from "lucide-react";
import { cx } from "./cx";

export type IconTileTone = "brand" | "gold" | "paper";

const TONE: Record<IconTileTone, string> = {
  brand: "text-brand-text",
  gold: "text-brand-text",
  paper: "text-brand-text",
};

/**
 * A bare lucide icon, no frame: the mark of a capability beside its name. 32px
 * square, 8px corners, 18px icon at a 1.5 stroke. "paper" is for tiles on a tinted card.
 * Decorative: the name next to it is the label.
 */
export function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: IconTileTone; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("inline-flex size-[18px] shrink-0 items-center justify-center", TONE[tone], className)}>
      <Icon size={18} strokeWidth={1.5} />
    </span>
  );
}
