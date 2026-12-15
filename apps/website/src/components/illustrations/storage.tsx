import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** A bucket with files in it: an image and a document. */
export function StorageArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <path d="M84 20h28l10 10v40H84Z" className={`${PAPER} ${BRAND}`} />
      <path d="M112 20v10h10M92 40h20M92 48h22M92 56h14" className={BRAND} />
      <rect x="128" y="28" width="36" height="44" rx="3" className={`${PAPER} ${INK}`} />
      <circle cx="154" cy="38" r="4" className={`${GOLD} ${INK}`} />
      <path d="M128 66l12-14 9 9 6-6 9 9" className={INK} />
      <path d="M62 74h116l-12 66a6 6 0 0 1-6 5H80a6 6 0 0 1-6-5Z" className={`${PAPER} ${INK}`} />
      <rect x="54" y="64" width="132" height="14" rx="4" className={`${TINT} ${INK}`} />
      <path d="M86 100h68M90 118h60" className={BRAND} strokeDasharray="3 5" />
    </Art>
  );
}
