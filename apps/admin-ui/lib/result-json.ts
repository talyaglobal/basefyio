// The pg driver hands numeric (1700) and bigint (20) columns back as strings
// so no precision is lost. In exported JSON they should be numbers, as long as
// the number round-trips exactly; otherwise the string is kept.
const NUMERIC_TYPE_IDS = new Set([1700, 20]);

export function rowsForJson(
  rows: Record<string, unknown>[] | undefined,
  fields: { name: string; dataTypeId: number }[] | undefined,
): Record<string, unknown>[] {
  const numericCols = (fields ?? []).filter((f) => NUMERIC_TYPE_IDS.has(f.dataTypeId)).map((f) => f.name);
  if (!rows || numericCols.length === 0) return rows ?? [];
  return rows.map((row) => {
    const out = { ...row };
    for (const col of numericCols) {
      const v = out[col];
      if (typeof v !== 'string' || v.trim() === '') continue;
      const n = Number(v);
      if (Number.isFinite(n) && Number.isSafeInteger(Math.trunc(n)) && String(n) === v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')) {
        out[col] = n;
      }
    }
    return out;
  });
}
