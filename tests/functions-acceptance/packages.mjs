#!/usr/bin/env node
// Package compatibility list (roadmap Stage 11, deliverable "30 packages"): each package is bundled into a function with an
// `npm:` specifier, deployed through the real API, called, and the result recorded as pass / fail with the reason
// (build failure, load failure or runtime failure). A failing package is retried once through esm.sh.
// Costs one deploy per package (+1 per retry): run it alone, the deploy limit is 60 per hour per project.
//   node packages.mjs [--only <regex>] [--no-esm] [--json file] [--md file]
import { writeFileSync } from 'node:fs';
import { Ctx, API, sleep } from './lib/client.mjs';

const args = process.argv.slice(2); const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const only = val('--only') ? new RegExp(val('--only')) : null;

// [display name, npm specifier, esm.sh specifier, import line body, test expression returning JSON-able value]
const P = [
  ['zod', 'zod@3', 'zod@3', "import { z } from '%'", "z.object({ a: z.number() }).parse({ a: 1 })"],
  ['date-fns', 'date-fns@3', 'date-fns@3', "import { format } from '%'", "format(new Date(0), 'yyyy-MM-dd')"],
  ['lodash-es', 'lodash-es@4', 'lodash-es@4', "import { chunk } from '%'", "chunk([1,2,3,4], 2)"],
  ['uuid', 'uuid@9', 'uuid@9', "import { v4 } from '%'", "v4().length"],
  ['nanoid', 'nanoid@5', 'nanoid@5', "import { nanoid } from '%'", "nanoid().length"],
  ['jose', 'jose@5', 'jose@5', "import { SignJWT, jwtVerify } from '%'", "await (async () => { const k = new TextEncoder().encode('0123456789abcdef0123456789abcdef'); const t = await new SignJWT({ a: 1 }).setProtectedHeader({ alg: 'HS256' }).sign(k); return (await jwtVerify(t, k)).payload.a; })()"],
  ['hono', 'hono@4', 'hono@4', "import { Hono } from '%'", "await (async () => { const a = new Hono(); a.get('/x', (c) => c.text('hi')); return await (await a.fetch(new Request('http://x/x'))).text(); })()"],
  ['itty-router', 'itty-router@5', 'itty-router@5', "import { Router } from '%'", "await (async () => { const r = Router(); r.get('/x', () => 'hi'); return await r.fetch(new Request('http://x/x')); })()"],
  ['ajv', 'ajv@8', 'ajv@8', "import Ajv from '%'", "new Ajv().compile({ type: 'number' })(3)"],
  ['yaml', 'yaml@2', 'yaml@2', "import YAML from '%'", "YAML.parse('a: 1').a"],
  ['marked', 'marked@12', 'marked@12', "import { marked } from '%'", "marked.parse('# hi')"],
  ['dayjs', 'dayjs@1', 'dayjs@1', "import dayjs from '%'", "dayjs('2020-01-02').year()"],
  ['stripe', 'stripe@16', 'stripe@16', "import Stripe from '%'", "(() => { const s = new Stripe('sk_test_x', { httpClient: Stripe.createFetchHttpClient() }); const p = JSON.stringify({ id: 'evt', object: 'event' }); const h = s.webhooks.generateTestHeaderString({ payload: p, secret: 'whsec_x' }); return s.webhooks.constructEvent(p, h, 'whsec_x').id; })()"],
  ['@supabase/supabase-js', '@supabase/supabase-js@2', '@supabase/supabase-js@2', "import { createClient } from '%'", "typeof createClient('https://x.example.com', 'k').from"],
  ['basefyio-js', 'basefyio-js@2', 'basefyio-js@2', "import * as bf from '%'", "Object.keys(bf).slice(0, 5)"],
  ['openai', 'openai@4', 'openai@4', "import OpenAI from '%'", "typeof new OpenAI({ apiKey: 'x' }).chat.completions.create"],
  ['@anthropic-ai/sdk', '@anthropic-ai/sdk@0.30', '@anthropic-ai/sdk@0.30', "import Anthropic from '%'", "typeof new Anthropic({ apiKey: 'x' }).messages.create"],
  ['firebase-admin', 'firebase-admin@12', 'firebase-admin@12', "import { initializeApp, cert } from '%/app'", "typeof initializeApp"],
  ['jpeg-js', 'jpeg-js@0.4.4', 'jpeg-js@0.4.4', "import jpeg from '%'", "jpeg.encode({ data: new Uint8Array(16 * 16 * 4), width: 16, height: 16 }, 50).data.length"],
  ['pngjs', 'pngjs@7', 'pngjs@7', "import { PNG } from '%'", "PNG.sync.write(new PNG({ width: 4, height: 4 })).length"],
  ['@jsquash/resize (WASM)', '@jsquash/resize@2', '@jsquash/resize@2', "import resize from '%'", "typeof resize"],
  ['sharp (native)', 'sharp@0.33', 'sharp@0.33', "import sharp from '%'", "typeof sharp"],
  ['pg (TCP driver)', 'pg@8', 'pg@8', "import pg from '%'", "typeof pg.Client"],
  ['axios', 'axios@1', 'axios@1', "import axios from '%'", "typeof axios.get"],
  ['node-fetch', 'node-fetch@3', 'node-fetch@3', "import fetch from '%'", "typeof fetch"],
  ['express', 'express@4', 'express@4', "import express from '%'", "typeof express()"],
  ['fast-xml-parser', 'fast-xml-parser@4', 'fast-xml-parser@4', "import { XMLParser } from '%'", "new XMLParser().parse('<a>1</a>').a"],
  ['bcryptjs', 'bcryptjs@2', 'bcryptjs@2', "import bcrypt from '%'", "bcrypt.compareSync('x', bcrypt.hashSync('x', 4))"],
  ['jsonwebtoken', 'jsonwebtoken@9', 'jsonwebtoken@9', "import jwt from '%'", "jwt.verify(jwt.sign({ a: 1 }, 's'), 's').a"],
  ['resend', 'resend@4', 'resend@4', "import { Resend } from '%'", "typeof new Resend('re_x').emails.send"],
].filter((p) => !only || only.test(p[0]));

const src = (spec, imp, expr) => `${imp.replace('%', spec)};\nexport default { async fetch() { try { const v = ${expr}; return Response.json({ ok: true, value: typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v)?.slice(0, 120) }); } catch (e) { return Response.json({ ok: false, error: String(e?.stack ?? e).slice(0, 400) }, { status: 500 }); } } };\n`;
const c = await new Ctx().init(); c.register({ pkg: 'key' });
const rows = [];
async function attempt(label, entry) {
  const d = await c.deploy('pkg', [{ path: 'index.ts', data: entry }]);
  if (d.status === 429) throw new Error('deploy rate limit reached (60 per hour); rerun the remaining packages later with --only');
  if (d.status >= 300) return { ok: false, stage: 'deploy', note: `${d.status} ${d.text.slice(0, 160)}` };
  if (d.version.status !== 'READY') return { ok: false, stage: 'build', note: (d.version.buildLog || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300), ms: d.ms };
  const r = await c.call('acc-pkg', { timeoutMs: 30_000 });
  if (r.status === 200 && r.json?.ok) return { ok: true, stage: 'run', note: String(r.json.value).slice(0, 80), ms: d.ms };
  return { ok: false, stage: 'run', note: `${r.status} ${(r.json?.error || r.json?.message || r.text).toString().replace(/\s+/g, ' ').slice(0, 260)}`, ms: d.ms };
}
try {
  for (const [name, npm, esm, imp, expr] of P) {
    let res = await attempt('npm', src(`npm:${npm}`, imp, expr)); let via = 'npm:';
    if (!res.ok && !args.includes('--no-esm')) { const res2 = await attempt('esm', src(`https://esm.sh/${esm}`, imp.replace("'%/app'", "'%/app'"), expr)); if (res2.ok) { res = { ...res2, note: res2.note + ` (npm: failed at ${res.stage}: ${res.note.slice(0, 120)})` }; via = 'esm.sh'; } else res.note += ` | esm.sh: ${res2.stage} ${res2.note.slice(0, 120)}`; }
    rows.push({ name, spec: npm, via: res.ok ? via : '-', ok: res.ok, stage: res.stage, note: res.note, deployMs: res.ms });
    console.log(`${res.ok ? 'pass' : 'FAIL'} ${name.padEnd(26)} ${res.ok ? 'via ' + via : res.stage}  ${res.note.slice(0, 140)}`); await sleep(300);
  }
} finally { await c.cleanup(); }
const pass = rows.filter((r) => r.ok).length; console.log(`\n${pass} of ${rows.length} packages work`);
const md = ['| Package | Result | Via | Build ms | Note |', '|---|---|---|---|---|', ...rows.map((r) => `| ${r.name} | ${r.ok ? 'pass' : '**fail** (' + r.stage + ')'} | ${r.via} | ${r.deployMs ?? ''} | ${String(r.note).replace(/\|/g, '/').replace(/\n/g, ' ')} |`)].join('\n');
if (val('--md')) writeFileSync(val('--md'), md + '\n'); if (val('--json')) writeFileSync(val('--json'), JSON.stringify(rows, null, 2));
