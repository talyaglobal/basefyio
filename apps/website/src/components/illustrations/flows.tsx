import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** A trigger, a step and two actions joined by arrows. */
export function FlowsArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <circle cx="38" cy="80" r="16" className={`${GOLD} ${INK}`} />
      <path d="M38 71v9l6 4" className={INK} />
      <path d="M56 80h22M72 75l6 5-6 5" className={BRAND} />
      <rect x="82" y="62" width="60" height="36" rx="6" className={`${TINT} ${BRAND}`} />
      <path d="M94 76h36M94 85h24" className={BRAND} />
      <path d="M142 80c14 0 12-34 26-34M162 41l6 5-6 5" className={BRAND} />
      <path d="M142 80c14 0 12 34 26 34M162 109l6 5-6 5" className={BRAND} />
      <rect x="172" y="30" width="48" height="32" rx="6" className={`${PAPER} ${INK}`} />
      <path d="M182 46h28" className={INK} />
      <rect x="172" y="98" width="48" height="32" rx="6" className={`${PAPER} ${INK}`} />
      <path d="M182 114h20" className={INK} />
    </Art>
  );
}
