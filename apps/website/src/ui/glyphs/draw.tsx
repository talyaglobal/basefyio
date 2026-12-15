/*
 * Drawing helpers shared by the glyph files. Every glyph is drawn on a 24×24 grid with a 1.5
 * stroke in currentColor (set once on the <svg> by Glyph), and follows the rules in glyph.tsx.
 */

/** The one tone shape of a glyph: an 18% fill of currentColor, no stroke. Drawn first. */
export const TONE = { fill: "currentColor", fillOpacity: 0.18, stroke: "none" } as const;

/** The optional solid "live" dot (r 1.25). At most one per glyph. */
export const DOT = { fill: "currentColor", stroke: "none", r: 1.25 } as const;

const n = (v: number) => String(Math.round(v * 100) / 100);

/** A point on a circle; angles in degrees, clockwise from 3 o'clock (screen coordinates). */
export function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** "M x y A …" for a circular arc from one angle to another, drawn clockwise. */
export function arc(cx: number, cy: number, r: number, from: number, to: number): string {
  const [x1, y1] = polar(cx, cy, r, from);
  const [x2, y2] = polar(cx, cy, r, to);
  const sweep = (((to - from) % 360) + 360) % 360;
  return `M${n(x1)} ${n(y1)}A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${n(x2)} ${n(y2)}`;
}

/** The straight edge between two circles (centre and radius each), from rim to rim plus a gap. */
export function edge(a: [number, number, number], b: [number, number, number], gap = 0): string {
  const [ax, ay, ar] = a;
  const [bx, by, br] = b;
  const len = Math.hypot(bx - ax, by - ay);
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  return `M${n(ax + ux * (ar + gap))} ${n(ay + uy * (ar + gap))}L${n(bx - ux * (br + gap))} ${n(by - uy * (br + gap))}`;
}

/** An open arrowhead (two strokes) at a tip, pointing along an angle in degrees, wings `size` long. */
export function head(tip: [number, number], deg: number, size = 2.5, spread = 45): string {
  const [x, y] = tip;
  const [ax, ay] = polar(x, y, size, deg + 180 - spread);
  const [bx, by] = polar(x, y, size, deg + 180 + spread);
  return `M${n(ax)} ${n(ay)}L${n(x)} ${n(y)}L${n(bx)} ${n(by)}`;
}
