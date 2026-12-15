import type { LucideIcon } from "lucide-react";
import { cx } from "./cx";

export type IconTileTone = "brand" | "gold" | "paper";

const TONE: Record<IconTileTone, string> = {
  brand: "bg-brand-subtle text-brand-text",
  gold: "bg-gold-subtle text-gold-text",
  paper: "bg-background text-brand-text",
};

/**
 * A lucide icon in a tinted rounded square: the mark of a capability beside its name. 32px
 * square, 8px corners, 18px icon at a 1.5 stroke. "paper" is for tiles on a tinted card.
 * Decorative: the name next to it is the label.
 */
export function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: IconTileTone; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-[8px]", TONE[tone], className)}>
      <Icon size={18} strokeWidth={1.5} />
    </span>
  );
}
