import { Art, BRAND, BRAND_FILL, DOT, GOLD, INK, type IllustrationProps } from "./frame";

/** Points in a vector space, a query point and the ring of its nearest neighbours. */
export function VectorsArt({ className }: IllustrationProps) {
  const far: Array<[number, number]> = [
    [44, 40], [62, 112], [78, 62], [52, 84], [92, 128], [176, 36], [196, 58], [204, 112], [168, 128],
    [188, 88], [104, 30], [150, 24], [36, 132], [212, 136],
  ];
  const near: Array<[number, number]> = [[112, 70], [146, 64], [138, 104]];
  return (
    <Art className={className}>
      <path d="M24 16v128h200" className={INK} />
      {far.map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.5" className={DOT} stroke="none" />
      ))}
      <circle cx="128" cy="80" r="34" className={BRAND} strokeDasharray="3 5" />
      {near.map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <path d={`M128 80L${x} ${y}`} className={BRAND} />
          <circle cx={x} cy={y} r="3.5" className={BRAND_FILL} stroke="none" />
        </g>
      ))}
      <circle cx="128" cy="80" r="6" className={`${GOLD} ${INK}`} />
    </Art>
  );
}
