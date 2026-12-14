#!/usr/bin/env node
// Records real responses of a basefyio project's public API as evidence files.
// Run from the repository root:  node scripts/evidence/record.mjs [options]
// Docs: docs/ops/evidence-pipeline.md. Output files are generated: never edit them by hand.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRedactor } from './lib/redact.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_REQUESTS = join(ROOT, 'scripts', 'evidence', 'requests');
const DEFAULT_OUT = join(ROOT, 'apps', 'website', 'content', 'evidence');
const MAX_BODY_BYTES = 64 * 1024;
const HEADER_ALLOW = ['content-type', 'content-range', 'x-max-rows', 'cache-control', 'preference-applied', 'retry-after', 'location'];
const PLACEHOLDERS = {
  '<anon-key>': 'BASEFYIO_ANON_KEY',
  '<service-key>': 'BASEFYIO_SERVICE_KEY',
  '<user-jwt>': 'BASEFYIO_USER_JWT',
};
const FORMS = ['curl', 'basefyio-js'];

export class EvidenceError extends Error {}

/** Environment names are documented in docs/ops/evidence-pipeline.md. */
export function readConfig(env = process.env) {
  const apiOrigin = (env.BASEFYIO_API_URL || 'https://api.basefyio.com').replace(/\/+$/, '').replace(/\/api$/, '');
  const secrets = [];
  const add = (name, label) => {
    if (env[name]) secrets.push({ value: env[name], label });
  };
  add('BASEFYIO_ANON_KEY', 'anon-key');
  add('BASEFYIO_SERVICE_KEY', 'service-key');
  add('BASEFYIO_USER_JWT', 'user-jwt');
  for (const extra of (env.BASEFYIO_EVIDENCE_REDACT || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    secrets.push({ value: extra, label: 'redacted' });
  }
  let host = '';
  try { host = new URL(apiOrigin).host; } catch { throw new EvidenceError('BASEFYIO_API_URL is not a valid URL'); }
  const projectId = env.BASEFYIO_PROJECT_ID || '';
  return {
    apiOrigin,
    apiBase: `${apiOrigin}/api`,
    env,
    redactor: createRedactor({
      secrets,
      urls: [`${apiOrigin}/api`, apiOrigin],
      hosts: [host],
      ids: projectId ? [projectId] : [],
    }),
  };
}

export function loadDefinitions(dir) {
  if (!existsSync(dir)) throw new EvidenceError(`no request folder: ${dir}`);
  const defs = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    let d;
    try { d = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { throw new EvidenceError(`${f}: not valid JSON (${e.message})`); }
    validateDefinition(d, f);
    defs.push(d);
  }
  const seen = new Set();
  for (const d of defs) {
    if (seen.has(d.id)) throw new EvidenceError(`duplicate id: ${d.id}`);
    seen.add(d.id);
  }
  return defs;
}

export function validateDefinition(d, file = 'definition') {
  const bad = (m) => { throw new EvidenceError(`${file}: ${m}`); };
  if (typeof d.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(d.id)) bad('"id" must be lowercase letters, digits and dashes');
  if (file.endsWith('.json') && file !== `${d.id}.json`) bad(`the file name must be ${d.id}.json`);
  if (typeof d.title !== 'string' || !d.title.trim()) bad('"title" is required');
  const r = d.request;
  if (!r || typeof r !== 'object') bad('"request" is required');
  if (!['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method)) bad('"request.method" must be GET, HEAD, POST, PATCH, PUT or DELETE');
  if (typeof r.path !== 'string' || !r.path.startsWith('/')) bad('"request.path" must start with "/" and is relative to <project-url> (the API base, ending in /api)');
  if (r.query != null && (typeof r.query !== 'object' || Array.isArray(r.query))) bad('"request.query" must be an object of strings');
  if (!d.display || typeof d.display !== 'object') bad('"display" is required');
  for (const f of FORMS) {
    if (typeof d.display[f] !== 'string' || !d.display[f].trim()) bad(`"display.${f}" is required (use "auto" for curl)`);
  }
  if (d.display['basefyio-js'] === 'auto') bad('"display.basefyio-js" is written by hand (it is code, not output)');
  if (d.expectStatus != null && !Number.isInteger(d.expectStatus)) bad('"expectStatus" must be an integer');
}

const encodePart = (s) => encodeURIComponent(s).replace(/%2C/gi, ',').replace(/%2A/gi, '*').replace(/%3A/gi, ':').replace(/%28/g, '(').replace(/%29/g, ')');

/** The request path with its query string, still containing placeholders. */
export function pathWithQuery(r, sub = (x) => x) {
  // `sub` runs on the raw value, before URL-encoding, so "<anon-key>" is still recognisable.
  const q = Object.entries(r.query ?? {}).map(([k, v]) => `${encodePart(k)}=${encodePart(sub(String(v)))}`).join('&');
  return q ? `${r.path}?${q}` : r.path;
}

function bodyText(r) {
  if (r.body == null) return null;
  return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
}

/** What readers see: placeholders only. Built from the definition, never from real values. */
export function buildDisplay(d) {
  const r = d.request;
  const url = `<project-url>${pathWithQuery(r)}`;
  let curl = d.display.curl;
  if (curl === 'auto') {
    const lines = [`curl ${r.method === 'GET' ? '' : `-X ${r.method} `}'${url}'`];
    for (const [k, v] of Object.entries(r.headers ?? {})) lines.push(`  -H '${k}: ${v}'`);
    const b = bodyText(r);
    if (b != null) {
      if (!Object.keys(r.headers ?? {}).some((h) => h.toLowerCase() === 'content-type')) lines.push(`  -H 'content-type: application/json'`);
      lines.push(`  -d '${b}'`);
    }
    curl = lines.join(' \\\n');
  }
  return {
    request: { method: r.method, url, headers: r.headers ?? {}, body: r.body ?? null },
    display: { curl, 'basefyio-js': d.display['basefyio-js'] },
  };
}

function substitute(str, env) {
  let out = str;
  for (const [ph, name] of Object.entries(PLACEHOLDERS)) {
    if (!out.includes(ph)) continue;
    if (!env[name]) throw new EvidenceError(`the request uses ${ph} but the environment variable ${name} is not set`);
    out = out.split(ph).join(env[name]);
  }
  const left = out.match(/(?:<|%3C)[a-z-]+-(?:key|jwt)(?:>|%3E)/i);
  if (left) throw new EvidenceError(`unknown placeholder ${left[0]}`);
  return out;
}

async function platformVersion(cfg) {
  try {
    const res = await fetch(`${cfg.apiBase}/health`, { signal: AbortSignal.timeout(15_000), redirect: 'manual' });
    if (res.ok) {
      const v = (await res.json())?.release?.version;
      if (typeof v === 'string' && /^\d+(\.\d+)*$/.test(v)) return { version: v, source: 'GET /api/health (release.version)' };
    }
  } catch { /* fall through */ }
  const pkg = JSON.parse(readFileSync(join(ROOT, 'apps', 'platform-api', 'package.json'), 'utf8'));
  return { version: pkg.version, source: 'apps/platform-api/package.json (the API did not expose a version)' };
}

/** Sends one request and returns the evidence document (already redacted and checked). */
export async function recordOne(def, cfg, version, now = new Date()) {
  const r = def.request;
  const mutating = def.mutates === true || !['GET', 'HEAD'].includes(r.method);
  if (mutating && !cfg.allowWrites) {
    throw new EvidenceError(`${def.id}: ${r.method} changes data; pass --allow-writes to record it`);
  }
  const headers = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) headers[k] = substitute(String(v), cfg.env);
  const body = bodyText(r);
  if (body != null && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  const url = cfg.apiBase + substitute(pathWithQuery(r, (x) => substitute(x, cfg.env)), cfg.env);

  const res = await fetch(url, {
    method: r.method,
    headers,
    body: body == null ? undefined : substitute(body, cfg.env),
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await res.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new EvidenceError(`${def.id}: the response is larger than ${MAX_BODY_BYTES} bytes; narrow the request with limit or select`);

  const expected = def.expectStatus;
  if (expected != null ? res.status !== expected : res.status < 200 || res.status >= 300) {
    throw new EvidenceError(`${def.id}: status ${res.status}, expected ${expected ?? 'a 2xx'}; nothing written (set "expectStatus" for an error example)`);
  }

  const kept = {};
  for (const name of HEADER_ALLOW) {
    const v = res.headers.get(name);
    if (v != null) kept[name] = v;
  }
  let parsed;
  const ct = res.headers.get('content-type') || '';
  if (/json/i.test(ct) && raw.trim()) {
    try { parsed = JSON.parse(raw); } catch { parsed = raw; }
  } else {
    parsed = raw === '' ? null : raw;
  }

  const shown = buildDisplay(def);
  const ver = version;
  const doc = {
    id: def.id,
    title: def.title,
    request: shown.request,
    display: shown.display,
    response: { status: res.status, headers: kept, body: parsed },
    recordedAt: now.toISOString(),
    platformVersion: ver.version,
    platformVersionSource: ver.source,
    source: def.source || `${r.method} /api${r.path}`,
    generatedBy: 'scripts/evidence/record.mjs',
  };
  const before = { ...cfg.redactor.counts };
  const clean = cfg.redactor.deep(doc);
  const leaks = cfg.redactor.findLeaks(JSON.stringify(clean));
  if (leaks.length) {
    throw new EvidenceError(`${def.id}: refusing to write, a secret would survive redaction (${leaks.join('; ')})`);
  }
  const redactions = {};
  for (const [k, n] of Object.entries(cfg.redactor.counts)) if (n - (before[k] ?? 0) > 0) redactions[k] = n - (before[k] ?? 0);
  return { doc: clean, redactions };
}

/** The part --check compares: the status and the set of key paths of the body. */
export function shapeOf(doc) {
  const paths = new Set();
  const walk = (v, p) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, `${p}[]`)); if (!v.length) paths.add(`${p}[]`); return; }
    if (v && typeof v === 'object') {
      const ks = Object.keys(v);
      if (!ks.length) paths.add(p || '{}');
      for (const k of ks) { paths.add(p ? `${p}.${k}` : k); walk(v[k], p ? `${p}.${k}` : k); }
    }
  };
  walk(doc.response.body, '');
  return { status: doc.response.status, keys: [...paths].sort() };
}

export function diffShape(stored, fresh) {
  const out = [];
  if (stored.status !== fresh.status) out.push(`status ${stored.status} -> ${fresh.status}`);
  const s = new Set(stored.keys), f = new Set(fresh.keys);
  for (const k of stored.keys) if (!f.has(k)) out.push(`key gone: ${k}`);
  for (const k of fresh.keys) if (!s.has(k)) out.push(`key new: ${k}`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      only: { type: 'string' },
      check: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'allow-writes': { type: 'boolean', default: false },
      requests: { type: 'string' },
      out: { type: 'string' },
      pace: { type: 'string', default: '600' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log('usage: node scripts/evidence/record.mjs [--only id[,id]] [--check] [--dry-run] [--allow-writes] [--requests dir] [--out dir] [--pace ms]');
    return 0;
  }
  const cfg = readConfig(env);
  cfg.allowWrites = values['allow-writes'];
  const reqDir = resolve(values.requests || DEFAULT_REQUESTS);
  const outDir = resolve(values.out || DEFAULT_OUT);
  let defs = loadDefinitions(reqDir);
  if (values.only) {
    const want = values.only.split(',').map((s) => s.trim());
    const missing = want.filter((id) => !defs.some((d) => d.id === id));
    if (missing.length) throw new EvidenceError(`--only: no such id: ${missing.join(', ')}`);
    defs = defs.filter((d) => want.includes(d.id));
  }
  if (!defs.length) throw new EvidenceError('no request definitions to run');
  if (!env.BASEFYIO_ANON_KEY && defs.some((d) => JSON.stringify(d.request).includes('<anon-key>'))) {
    throw new EvidenceError('BASEFYIO_ANON_KEY is not set');
  }

  const version = await platformVersion(cfg);
  console.log(`platform version ${version.version} (${version.source})`);
  let failed = 0;
  for (const [i, def] of defs.entries()) {
    if (i > 0) await sleep(Number(values.pace) || 0);
    const file = join(outDir, `${def.id}.json`);
    if ((values.check || values['dry-run']) && (def.mutates === true || !['GET', 'HEAD'].includes(def.request.method))) {
      // --check and --dry-run never send a request that changes data, even with --allow-writes.
      console.log(`skipped ${def.id}: ${def.request.method} changes data; --check and --dry-run do not send it`);
      continue;
    }
    try {
      const { doc, redactions } = await recordOne(def, cfg, version);
      const note = Object.keys(redactions).length ? ` redactions: ${Object.entries(redactions).map(([k, n]) => `${k} x${n}`).join(', ')}` : '';
      if (values.check) {
        if (!existsSync(file)) throw new EvidenceError(`${def.id}: no stored file at ${file}`);
        const stored = JSON.parse(readFileSync(file, 'utf8'));
        const d = diffShape(shapeOf(stored), shapeOf(doc));
        if (JSON.stringify(stored.request) !== JSON.stringify(doc.request) || JSON.stringify(stored.display) !== JSON.stringify(doc.display)) {
          d.push('the request definition changed since this file was recorded');
        }
        if (d.length) throw new EvidenceError(`${def.id}: shape differs from the stored file: ${d.join('; ')}`);
        console.log(`ok      ${def.id}: status ${doc.response.status}, shape matches${note}`);
      } else if (values['dry-run']) {
        console.log(`dry-run ${def.id}: status ${doc.response.status}, ${Buffer.byteLength(JSON.stringify(doc))} bytes, would write ${file}${note}`);
      } else {
        mkdirSync(outDir, { recursive: true });
        // Re-recording an unchanged response must not produce a diff: keep the old file (and its recordedAt).
        if (existsSync(file)) {
          const old = JSON.parse(readFileSync(file, 'utf8'));
          if (JSON.stringify({ ...old, recordedAt: 0 }) === JSON.stringify({ ...doc, recordedAt: 0 })) {
            console.log(`same    ${def.id}: unchanged, file kept`);
            continue;
          }
        }
        writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
        console.log(`wrote   ${def.id}: status ${doc.response.status}, ${file}${note}`);
      }
    } catch (e) {
      failed++;
      const msg = e instanceof EvidenceError ? e.message : `${def.id}: ${e?.name === 'TimeoutError' ? 'request timed out' : 'request failed'}`;
      console.error(`FAIL    ${cfg.redactor.text(msg)}`);
    }
  }
  if (failed) console.error(`${failed} of ${defs.length} failed`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => process.exit(c), (e) => {
    console.error(`error: ${e instanceof EvidenceError || e?.safe ? e.message : 'unexpected failure'}`);
    process.exit(2);
  });
}
