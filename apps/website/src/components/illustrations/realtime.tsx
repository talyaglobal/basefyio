import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** Two endpoints and the change travelling between them as waves. */
export function RealtimeArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <rect x="20" y="52" width="56" height="56" rx="8" className={`${TINT} ${INK}`} />
      <ellipse cx="48" cy="68" rx="14" ry="5" className={`${PAPER} ${INK}`} />
      <path d="M34 68v22c0 3 6 5 14 5s14-2 14-5V68M34 79c0 3 6 5 14 5s14-2 14-5" className={INK} />
      <rect x="164" y="52" width="56" height="56" rx="8" className={`${PAPER} ${INK}`} />
      <path d="M176 68h32M176 80h24M176 92h28" className={INK} />
      <path d="M84 80h72" className={BRAND} strokeDasharray="3 5" />
      <path d="M96 62q10 18 0 36M108 54q14 26 0 52M120 46q18 34 0 68" className={BRAND} />
      <circle cx="138" cy="80" r="5" className={`${GOLD} ${INK}`} />
      <path d="M150 74l6 6-6 6" className={BRAND} />
    </Art>
  );
}
