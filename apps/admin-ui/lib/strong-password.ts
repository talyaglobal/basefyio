/** Characters that are easy to confuse when read aloud or typed by hand are left out. */
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

/** A whole number from 0 up to (not including) `max`, from the browser's secure generator, without modulo bias. */
function randomBelow(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const word = new Uint32Array(1);
  do crypto.getRandomValues(word);
  while (word[0] >= limit);
  return word[0] % max;
}

/** A password with at least one lower case letter, upper case letter, digit and symbol. */
export function strongPassword(length: number, symbols: string): string {
  const pick = (set: string) => set[randomBelow(set.length)];
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(symbols)];
  while (chars.length < length) chars.push(pick(LOWER + UPPER + DIGITS + symbols));
  // Shuffled, so the four fixed classes are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
