/**
 * A device name as it can be shown: the asking app chooses it, so control, invisible and text-direction characters
 * go (they could make the consent page read differently), and it is cut to a length that fits the page.
 */
export function displayText(value: unknown, max = 64): unknown {
  if (typeof value !== 'string') return value;
  return Array.from(value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, max)
    .join('')
    .trim();
}
