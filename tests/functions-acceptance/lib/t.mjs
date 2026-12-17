// Tiny assertion helpers. A test throws to fail, throws Skip to skip (with the reason in the table).
export class Skip extends Error {}
export const skip = (why) => { throw new Skip(why); };
export function eq(actual, expected, what = 'value') {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
export function ok(cond, what = 'condition') { if (!cond) throw new Error(`${what} is false`); }
export function relay(r, status, code) {
  eq(r.status, status, 'status');
  eq(r.relay, true, 'x-bf-relay-error header');
  eq(r.json?.code, code, 'relay code');
  eq(r.code, code.toUpperCase(), 'sb-error-code header');
}
export function own(r, status) { eq(r.status, status, 'status'); eq(r.relay, false, 'relay marker must be absent (the function answered)'); }
