/**
 * Deck colors as hex, taken from the dashboard's design tokens (globals.css HSL values), so the
 * exports match the console. The viewer uses Inter; exports use Arial (PPTX, DOCX) and
 * Helvetica (PDF), which every viewer has.
 */
export const deckTheme = {
  primary: '0D63DD',
  primarySoft: 'E7EFFC',
  foreground: '0F172A',
  muted: '5C6370',
  border: 'E2E5EA',
  background: 'F8F9FB',
  surface: 'FFFFFF',
  amber: 'B45309',
  amberSoft: 'FEF3C7',
  font: 'Arial',
  pdfFont: 'helvetica',
} as const;

export const hex = (c: string) => `#${c}`;

/** Slide stage size in CSS pixels; 16:9. Exports scale from this. */
export const STAGE_W = 960;
export const STAGE_H = 540;

/** Font size for a list, by how many items it holds (shared by viewer and exports, in px at 960 wide). */
export function listFontSize(count: number): number {
  if (count <= 4) return 22;
  if (count <= 6) return 19;
  if (count <= 8) return 16;
  return 14;
}
