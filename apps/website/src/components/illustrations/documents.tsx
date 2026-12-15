import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** A collection of JSON documents, stacked, each a set of keys and values. */
export function DocumentsArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <rect x="92" y="16" width="112" height="84" rx="6" className={`${PAPER} ${BRAND}`} />
      <rect x="64" y="34" width="112" height="84" rx="6" className={`${TINT} ${BRAND}`} />
      <rect x="36" y="52" width="112" height="92" rx="6" className={`${PAPER} ${INK}`} />
      <path d="M56 66c-5 0-6 3-6 7v10c0 3-2 5-5 5 3 0 5 2 5 5v10c0 4 1 7 6 7" className={INK} />
      <path d="M128 66c5 0 6 3 6 7v10c0 3 2 5 5 5-3 0-5 2-5 5v10c0 4-1 7-6 7" className={INK} />
      <path d="M64 76h20M64 92h24M64 108h16" className={INK} />
      <path d="M92 76h24M96 92h20M88 108h28" className={BRAND} />
      <circle cx="56" cy="130" r="4" className={`${GOLD} ${INK}`} />
      <path d="M66 130h40" className={INK} />
    </Art>
  );
}
