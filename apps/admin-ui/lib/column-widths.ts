/**
 * Grid column widths come from the column's name and type, never from the rows,
 * so adding the first row (or paging) does not move the click targets.
 */
const BY_TYPE: [RegExp, number][] = [
  [/^bool/, 100],
  [/^(smallint|integer|bigint|int|serial|bigserial|numeric|decimal|real|double)/, 130],
  [/^uuid/, 250],
  [/^timestamp/, 220],
  [/^(date|time)/, 140],
];

const MAX_WIDTH = 360;
const DEFAULT_WIDTH = 220;

export function columnWidth(name: string, type = ''): number {
  const t = type.toLowerCase();
  const forValues = BY_TYPE.find(([re]) => re.test(t))?.[1] ?? DEFAULT_WIDTH;
  // Header: padding, key icon and edit button, then the name and the smaller type label.
  const forHeader = 74 + name.length * 7 + type.length * 6;
  return Math.min(MAX_WIDTH, Math.max(forValues, forHeader));
}
