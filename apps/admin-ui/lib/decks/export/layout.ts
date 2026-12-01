import type { Slide } from '../schema';

/**
 * Slide geometry in stage pixels (960 x 540, 16:9). The PDF uses it 1:1 as points; the PPTX
 * divides by 96 to get inches (a 10 x 5.625 in slide). The viewer uses the same numbers in CSS.
 */
export const G = {
  w: 960,
  h: 540,
  padX: 56,
  accentH: 6,
  kickerY: 34,
  titleY: 58,
  titleH: 70,
  bodyY: 142,
  footerY: 506,
  bannerH: 30,
} as const;

/** Bottom edge of the body area, leaving room for the footer and an owner-input banner. */
export function bodyBottom(slide: Slide): number {
  return slide.placeholder ? G.footerY - G.bannerH - 16 : G.footerY - 14;
}

export const bodyWidth = G.w - 2 * G.padX;
