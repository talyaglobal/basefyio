/** Turn a tool's own output into counts and a short list of failures. */
const ANSI = /\u001b\[[0-9;]*m/g;
/** Nothing that looks like a credential may reach a stored run. */
const SECRET = /(eyJ[\w-]{8,}\.[\w-]+\.[\w-]+|\b(?:sk|pk|rk|whsec|bf_pat|bf)_[\w-]{12,}|:\/\/[^\s:/@]+:[^\s@]+@)/g;

export const clean = (s, max = 600) => String(s ?? '').replace(ANSI, '').replace(SECRET, '[redacted]').trim().slice(0, max);

const last = (text, re) => {
  const all = [...text.matchAll(re)];
  return all.length ? Number(all.at(-1)[1]) : null;
};

/** jest --json and vitest --reporter=json share one shape. */
export function parseJest(json) {
  const failures = [];
  const files = [];
  for (const file of json.testResults ?? []) {
    const bad = (file.assertionResults ?? []).filter((a) => a.status === 'failed');
    const name = String(file.name ?? '').replace(/^.*?\/((?:src|test|lib|components|app)\/)/, '$1');
    if (bad.length || file.status === 'failed') files.push(file.name);
    for (const a of bad) failures.push({ name: clean(`${name}: ${a.fullName ?? a.title}`, 300), message: clean(a.failureMessages?.[0]) });
    // A file that does not even load has no assertions, only a message.
    if (!bad.length && file.status === 'failed') failures.push({ name: clean(`${name}: did not load`, 300), message: clean(file.message) });
  }
  const unloaded = failures.filter((f) => f.name.endsWith(': did not load')).length;
  return {
    passed: json.numPassedTests ?? 0,
    failed: (json.numFailedTests ?? 0) + unloaded,
    skipped: (json.numPendingTests ?? 0) + (json.numTodoTests ?? 0),
    failures,
    files,
  };
}

export function parseNode(text) {
  const t = text.replace(ANSI, '');
  const passed = last(t, /^(?:#|ℹ) pass (\d+)/gm);
  if (passed === null) return null;
  const names = [...t.matchAll(/^\s*(?:not ok \d+ -|✖) (.+)$/gm)].map((m) => m[1]).filter((n) => !/^failing tests/.test(n));
  return {
    passed,
    failed: (last(t, /^(?:#|ℹ) fail (\d+)/gm) ?? 0) + (last(t, /^(?:#|ℹ) cancelled (\d+)/gm) ?? 0),
    skipped: last(t, /^(?:#|ℹ) skipped (\d+)/gm) ?? 0,
    failures: [...new Set(names)].map((name) => ({ name: clean(name, 300), message: '' })),
  };
}

export function parseDeno(text) {
  const t = text.replace(ANSI, '');
  const passed = last(t, /\| (\d+) passed/g) ?? last(t, /(\d+) passed/g);
  if (passed === null) return null;
  const names = [...t.matchAll(/^(.+?) \.\.\. FAILED/gm)].map((m) => m[1]);
  return {
    passed,
    failed: last(t, /(\d+) failed/g) ?? 0,
    skipped: last(t, /(\d+) ignored/g) ?? 0,
    failures: names.map((name) => ({ name: clean(name, 300), message: '' })),
  };
}

export function parseExit(code, text, title) {
  return code === 0
    ? { passed: 1, failed: 0, skipped: 0, failures: [] }
    : { passed: 0, failed: 1, skipped: 0, failures: [{ name: title, message: clean(text.slice(-1500), 1500) }] };
}

/** A runner that crashed after printing green counts is still a failure. */
export function finish(result, code, text, title) {
  if (!result) return { passed: 0, failed: 1, skipped: 0, failures: [{ name: `${title}: no result`, message: clean(text.slice(-1500), 1500) }] };
  if (code !== 0 && result.failed === 0)
    return { ...result, failed: 1, failures: [{ name: `${title}: exit code ${code}`, message: clean(text.slice(-1500), 1500) }] };
  return result;
}
