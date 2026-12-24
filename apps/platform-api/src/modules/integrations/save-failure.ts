/** A variable a deployment target did not store: with the target's reason, or without one when this project has no value for it. */
export interface UnsavedVariable {
  key: string;
  reason?: string;
}

/** The list a refusal quotes in English (`reason`), and the same in parts for the dashboard's own sentence. */
export function saveFailure(unsaved: UnsavedVariable[]): { reason: string; kind: 'missing' | 'failed' | 'both'; missing: string; failed: string } {
  const text = (v: UnsavedVariable) => `${v.key} (${v.reason ?? 'no value available on this project'})`;
  const missing = unsaved.filter((v) => v.reason === undefined);
  const failed = unsaved.filter((v) => v.reason !== undefined);
  return {
    reason: unsaved.map(text).join('; '),
    kind: !missing.length ? 'failed' : failed.length ? 'both' : 'missing',
    missing: missing.map((v) => v.key).join(', '),
    failed: failed.map(text).join('; '),
  };
}
