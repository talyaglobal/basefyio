import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** A nightly clock beside an archive box: the copy that is kept, and the way back to it. */
export function BackupsArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <rect x="104" y="72" width="108" height="68" rx="4" className={`${PAPER} ${INK}`} />
      <rect x="96" y="56" width="124" height="20" rx="4" className={`${TINT} ${INK}`} />
      <rect x="142" y="90" width="32" height="10" rx="5" className={BRAND} />
      <path d="M120 120h76" className={BRAND} strokeDasharray="3 5" />
      <circle cx="68" cy="62" r="34" className={`${PAPER} ${BRAND}`} />
      <path d="M68 32v5M98 62h-5M68 92v-5M38 62h5" className={BRAND} />
      <path d="M68 62V44M68 62l12 8" className={INK} />
      <circle cx="68" cy="62" r="4" className={`${GOLD} ${INK}`} />
      <path d="M34 108c8 16 26 26 46 22M80 130l-6-7M80 130l-8 4" className={BRAND} />
    </Art>
  );
}
