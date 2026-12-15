import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** Two columns set side by side, row by row: a comparison. */
export function CompareArt({ className }: IllustrationProps) {
  const rows = [52, 76, 100, 124];
  return (
    <Art className={className}>
      <rect x="28" y="20" width="88" height="124" rx="6" className={`${PAPER} ${INK}`} />
      <rect x="124" y="20" width="88" height="124" rx="6" className={`${PAPER} ${BRAND}`} />
      <path d="M28 40V26a6 6 0 0 1 6-6h76a6 6 0 0 1 6 6v14Z" className={`${TINT} ${INK}`} />
      <path d="M124 40V26a6 6 0 0 1 6-6h76a6 6 0 0 1 6 6v14Z" className={`${TINT} ${BRAND}`} />
      {rows.map((y) => (
        <g key={y}>
          <path d={`M40 ${y}h48M136 ${y}h40`} className={INK} />
          <path d={`M190 ${y - 3}l3 3 6-6`} className={BRAND} />
        </g>
      ))}
      <circle cx="196" cy="30" r="5" className={`${GOLD} ${INK}`} />
    </Art>
  );
}
