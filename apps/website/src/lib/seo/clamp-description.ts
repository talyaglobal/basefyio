/** Search results show about 160 description characters; the rest is cut off. */
const DESCRIPTION_MAX = 160;

/** Cut a long description after its last whole word and drop the punctuation left at the end. */
export function clampDescription(text: string): string {
  if (text.length <= DESCRIPTION_MAX) return text;
  const cut = text.slice(0, DESCRIPTION_MAX - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:.-]+$/, "")}…`;
}
