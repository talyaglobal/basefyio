/** The read routes of the API, taken from the controllers, so a new one is checked without being listed by hand. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Not called: they stream, download, redirect, change something although they are a GET, or cost money. */
export const SKIP = [
  [/callback|unsubscribe|confirm|authorize|connect-url|oauth|verify|cli-login|cli-state|password-session/, 'part of a sign-in or e-mail link'],
  [/stream|\/events$|inspect$|^mcp$/, 'an open stream'],
  [/download|export/, 'a download'],
  [/rag\/search|recommendations\//, 'calls the embedding provider'],
];

/** Routes a normal account must be refused on. */
export const STAFF_ONLY =
  /^(admin|root|metrics|observability|auth\/management|billing\/management|features\/management)(\/|$)|^(health\/details|platform-status\/console|projects\/deletion-reasons)$/;

/** Routes that answer without a sign-in on purpose. A new public route is added here by hand. */
export const PUBLIC =
  /^(auth\/config|auth\/captcha|billing\/(launch-pricing|plans|rates)|careers\/postings|features|health|health\/ready|platform-status\/(history|public))$/;

export function routesOf(source) {
  const out = [];
  for (const part of source.split('@Controller(').slice(1)) {
    const base = /^\s*(?:\{[^}]*?path:\s*)?'([^']*)'/.exec(part)?.[1] ?? '';
    for (const [, path = ''] of part.matchAll(/@Get\((?:'([^']*)')?\)/g)) out.push([base, path].filter(Boolean).join('/'));
  }
  return out;
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.controller.ts') ? [join(dir, e.name)] : [],
  );
}

/** Every route that needs no id, or only the id of a project or a team, filled in with ours. */
export function plan(srcDir, { projectId, teamId }) {
  const all = [...new Set(files(srcDir).flatMap((f) => routesOf(readFileSync(f, 'utf8'))))].sort();
  const calls = [];
  for (const route of all) {
    const path = route
      .replace(/^(projects|p)\/:(projectId|id)(?=\/|$)/, `$1/${projectId}`)
      .replace(/^(teams|team-integrations)\/:(teamId|id)(?=\/|$)/, `$1/${teamId}`);
    if (/[:*]/.test(path)) continue;
    const skip = SKIP.find(([re]) => re.test(route))?.[1];
    calls.push({ route, path, staff: STAFF_ONLY.test(route), ...(skip ? { skip } : {}) });
  }
  return calls;
}

/** What an answer means: PASS, FAIL or SKIP, with a note for the last two. */
export function judge({ staff }, { status, code }) {
  if (status === 503 && code === 'FEATURE_NOT_AVAILABLE') return ['SKIP', 'not switched on here'];
  if (!status || status >= 500) return ['FAIL', status ? `answered ${status}` : 'no answer'];
  if (staff && status !== 401 && status !== 403 && status !== 404) return ['FAIL', `a normal account got ${status} on a staff route`];
  return ['PASS', ''];
}

/** The data API a project's public (anon) key may read, besides PUBLIC. Everything else must refuse the key. */
export const PUBLIC_KEY = /^rest\/v1\/(embeddings\/(disclosure|status)|realtime\/bindings)$/;

/** The same without a sign-in, bare or with the project's public key: only the listed routes may answer. */
export function judgeAnonymous({ route }, { status }, withPublicKey = false) {
  if (!status || status >= 500) return ['FAIL', status ? `answered ${status}` : 'no answer'];
  if (status < 400 && !PUBLIC.test(route) && !(withPublicKey && PUBLIC_KEY.test(route))) {
    return ['FAIL', `answered ${status} ${withPublicKey ? 'to the public key' : 'without a sign-in'}`];
  }
  return ['PASS', ''];
}
