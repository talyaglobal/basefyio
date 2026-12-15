import { Art, BRAND, GOLD, INK, PAPER, TINT, type IllustrationProps } from "./frame";

/** An open book with a bookmark: a guide to read through. */
export function GuidesArt({ className }: IllustrationProps) {
  return (
    <Art className={className}>
      <path d="M120 40c-20-12-52-14-84-8v100c32-6 64-4 84 8Z" className={`${PAPER} ${INK}`} />
      <path d="M120 40c20-12 52-14 84-8v100c-32-6-64-4-84 8Z" className={`${TINT} ${BRAND}`} />
      <path d="M120 40v100" className={INK} />
      <path d="M52 56c18-3 36-2 52 4M52 74c18-3 36-2 52 4M52 92c18-3 36-2 52 4" className={INK} />
      <path d="M136 60c16-6 34-7 52-4M136 78c16-6 34-7 52-4" className={BRAND} />
      <path d="M170 30v36l8-6 8 6V30" className={`${GOLD} ${INK}`} />
    </Art>
  );
}
