import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** A stack of tables: one project's database, its header row and its rows. */
export function DatabaseArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <rect x="64" y="14" width="144" height="100" rx="6" className={`${PAPER} ${BRAND}`} />
      <rect x="52" y="24" width="152" height="104" rx="6" className={`${PAPER} ${BRAND}`} />
      <rect x="40" y="34" width="160" height="112" rx="6" className={`${PAPER} ${INK}`} />
      <path d="M40 58V40a6 6 0 0 1 6-6h148a6 6 0 0 1 6 6v18Z" className={`${TINT} ${INK}`} />
      <path d="M40 80h160M40 102h160M40 124h160M84 58v88" className={INK} />
      <circle cx="56" cy="46" r="4" className={`${GOLD} ${INK}`} />
      <path d="M94 46h36M146 46h28" className={BRAND} />
      <path d="M52 69h20M52 91h20M52 113h20M52 135h20" className={INK} />
      <path d="M96 69h56M96 91h80M96 113h44M96 135h68" className={BRAND} />
    </Art>
  );
}
