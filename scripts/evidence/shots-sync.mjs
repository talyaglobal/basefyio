#!/usr/bin/env node
// Copies freshly captured screenshots into the repository only where the picture really changed.
// A capture always differs in bytes (encoder noise, clocks), so each file is compared by pixels:
// a file is replaced when more than 0.5 % of its pixels differ by a visible amount.
//   node scripts/evidence/shots-sync.mjs <captured dir> <repo shots dir>
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sharp = createRequire(join(ROOT, 'apps', 'website', 'package.json'))('sharp');
const [from, to] = process.argv.slice(2).map((p) => resolve(p));
if (!from || !to) { console.error('usage: shots-sync.mjs <captured dir> <repo shots dir>'); process.exit(2); }

const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'));
const old = existsSync(join(to, 'manifest.json')) ? JSON.parse(readFileSync(join(to, 'manifest.json'), 'utf8')) : { shots: [] };
const raw = async (f) => (await sharp(f).raw().ensureAlpha().toBuffer({ resolveWithObject: true }));

let changed = 0;
const shots = [];
for (const shot of manifest.shots) {
  const next = join(from, shot.file);
  const prev = join(to, shot.file);
  const before = old.shots.find((s) => s.file === shot.file);
  let differs = !existsSync(prev);
  if (!differs) {
    const a = await raw(prev);
    const b = await raw(next);
    if (a.info.width !== b.info.width || a.info.height !== b.info.height) differs = true;
    else {
      let n = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 48) n++;
      }
      differs = n / (a.data.length / 4) > 0.005;
    }
  }
  if (differs) { copyFileSync(next, prev); changed++; shots.push(shot); console.log(`updated ${shot.file}`); }
  else shots.push(before ?? shot);
}
if (changed) writeFileSync(join(to, 'manifest.json'), JSON.stringify({ ...manifest, shots }, null, 2) + '\n');
else console.log('no visible change');
