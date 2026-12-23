import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

/**
 * A request to another service without a time limit waits up to five minutes when that service hangs,
 * and holds the customer's request, a scheduled job or an alert with it.
 */
const SRC = join(__dirname, '..');

/** Calls that may go without one, each with its reason. */
const ALLOWED: Record<string, string> = {
  'codefyio/adapter.ts': 'client library that runs outside the API',
  'modules/provisioning/providers/hetzner/hetzner.client.ts': 'a create given up on and sent again could buy a second server',
  'modules/edge-functions/functions-probe.service.ts': 'passes on the options of its caller, which set the limit',
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !/spec\.ts$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/** The text of every `fetch(...)` call in the source that names no signal. */
function unlimited(source: string): string[] {
  const code = source.replace(/^\s*(\*|\/\/|\/\*).*$/gm, '');
  return [...code.matchAll(/(?<![\w.])(?<!async )fetch\(/g)].flatMap((m) => {
    let end = m.index! + m[0].length;
    for (let depth = 1; depth && end < code.length; end++) depth += code[end] === '(' ? 1 : code[end] === ')' ? -1 : 0;
    const call = code.slice(m.index!, end);
    return /signal|timeoutMs/.test(call) ? [] : [call.replace(/\s+/g, ' ').slice(0, 100)];
  });
}

it('recognises a call with and without a limit', () => {
  expect(unlimited('await fetch(url, { headers: h(a) })')).toHaveLength(1);
  expect(unlimited('await fetch(url, { headers: h(a), signal: s })')).toEqual([]);
  expect(unlimited('this.client.fetch(url)')).toEqual([]);
});

it('every request to another service has a time limit', () => {
  const open = files(SRC).flatMap((f) => {
    const name = relative(SRC, f);
    return name in ALLOWED ? [] : unlimited(readFileSync(f, 'utf8')).map((c) => `${name}: ${c}`);
  });
  expect(open).toEqual([]);
});
