#!/usr/bin/env node
// Copies freshly captured screenshots into the repository only where the picture really changed.
// A capture always differs in bytes (encoder noise, clocks), so each file is compared by pixels:
// a file is replaced when more than 0.5 % of its pixels differ by a visible amount. The dashboard's header is
// also counted on its own: it is small, it holds no clock, and a change in it is in every picture.
// A run touches only the languages it captured (lib/shots-locales.mjs).
//   node scripts/evidence/shots-sync.mjs <captured dir> <repo shots dir>
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeManifests } from './lib/shots-locales.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sharp = createRequire(join(ROOT, 'apps', 'website', 'package.json'))('sharp');
const [from, to] = process.argv.slice(2).map((p) => resolve(p));
if (!from || !to) { console.error('usage: shots-sync.mjs <captured dir> <repo shots dir>'); process.exit(2); }

const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'));
const old = existsSync(join(to, 'manifest.json')) ? JSON.parse(readFileSync(join(to, 'manifest.json'), 'utf8')) : { shots: [] };
const raw = async (f) => (await sharp(f).raw().ensureAlpha().toBuffer({ resolveWithObject: true }));

/** Height of the dashboard's header as a share of the picture's width (56 of 1440 CSS px). */
const HEADER = 56 / 1440;
const LIMIT = 0.005;

const differing = new Set();
for (const shot of [...manifest.shots, ...Object.values(manifest.localized ?? {}).flat()]) {
  const next = join(from, shot.file);
  const prev = join(to, shot.file);
  let differs = !existsSync(prev);
  if (!differs) {
    const a = await raw(prev);
    const b = await raw(next);
    if (a.info.width !== b.info.width || a.info.height !== b.info.height) differs = true;
    else {
      const headerEnd = Math.round(a.info.width * HEADER) * a.info.width * 4;
      let n = 0;
      let inHeader = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 48) {
          n++;
          if (i < headerEnd) inHeader++;
        }
      }
      differs = n / (a.data.length / 4) > LIMIT || inHeader / (headerEnd / 4) > LIMIT;
    }
  }
  if (!differs) continue;
  mkdirSync(dirname(prev), { recursive: true });
  copyFileSync(next, prev);
  differing.add(shot.file);
  console.log(`updated ${shot.file}`);
}
const merged = mergeManifests(old, manifest, (shot, before) => (differing.has(shot.file) || !before ? shot : before));
if (differing.size) writeFileSync(join(to, 'manifest.json'), JSON.stringify(merged, null, 2) + '\n');
else console.log('no visible change');
