import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** Signed-in users as rows, one of them unlocked by a key. */
export function AuthArt({ className }: IllustrationProps) {
  const rows = [30, 68, 106];
  return (
    <Art className={className}>
      {rows.map((y, i) => (
        <g key={y}>
          <rect x="24" y={y} width="132" height="28" rx="6" className={i === 1 ? `${TINT} ${BRAND}` : `${PAPER} ${INK}`} />
          <circle cx="40" cy={y + 11} r="3.5" className={`${PAPER} ${i === 1 ? BRAND : INK}`} />
          <path d={`M33 ${y + 22}a7 6 0 0 1 14 0`} className={i === 1 ? BRAND : INK} />
          <path d={`M56 ${y + 10}h52M56 ${y + 18}h32`} className={i === 1 ? BRAND : INK} />
        </g>
      ))}
      <path d="M184 82h-36M156 82v9M165 82v6" className={INK} />
      <circle cx="200" cy="82" r="16" className={`${GOLD} ${INK}`} />
      <circle cx="205" cy="82" r="5" className={`${PAPER} ${INK}`} />
    </Art>
  );
}
