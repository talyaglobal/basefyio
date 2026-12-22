/**
 * Which plans of `GET /api/billing/plans` get a card and a table column: the public ones named in
 * `offered` (the `plans` of plan-facts.json), cheapest first. Enterprise is not among them even
 * though the endpoint lists it: its own card states the starting price and limits. A plan kept for
 * existing customers but no longer sold (Business) is left out too. No imports, so `node --test`
 * runs it as is.
 */
export function offeredPlans<T extends { name: string; isPublic: boolean; priceMonthly: number }>(
  live: T[],
  offered: Iterable<string>,
): T[] {
  const names = new Set(offered);
  return live.filter((p) => p.isPublic && names.has(p.name)).sort((a, b) => a.priceMonthly - b.priceMonthly);
}
