#!/usr/bin/env node
// Copies the function templates (templates/<id>/index.ts + templates/templates.json) into the dashboard and the
// website, so that the code people copy is the code this suite deploys and calls (suites/templates.mjs).
//   node templates.mjs --write   regenerate the copies
//   node templates.mjs --check   exit 1 when a copy differs (CI and the unit tests use this)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_DIR, TARGETS, renderModule } from './lib/templates-render.mjs';

const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : null;
if (!mode) {
  console.error('usage: node templates.mjs --write | --check');
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(join(ROOT_DIR, 'templates', 'templates.json'), 'utf8'));
const out = renderModule(manifest, (id) => readFileSync(join(ROOT_DIR, 'templates', id, 'index.ts'), 'utf8'));
let stale = 0;
for (const target of TARGETS) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current === out) continue;
  if (mode === 'write') {
    writeFileSync(target, out);
    console.log(`wrote ${target}`);
  } else {
    console.error(`stale: ${target} (run  node tests/functions-acceptance/templates.mjs --write)`);
    stale++;
  }
}
if (stale) process.exit(1);
if (mode === 'check') console.log(`templates in sync (${manifest.templates.length})`);
