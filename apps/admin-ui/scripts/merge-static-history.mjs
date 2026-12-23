#!/usr/bin/env node
// Keeps the hashed Next.js assets of earlier releases inside the new image, so a
// browser that still runs the previous release's JavaScript finds its chunks after
// a release (blue/green switch or rolling update) instead of a 404.
//
// The Docker build copies the previous image's .next/static next to the fresh
// build and runs this script. It reads the previous image's history manifest
// (.next/static/skew-history.json), adds an entry for the new build, keeps every
// entry that is among the newest KEEP_BUILDS builds OR younger than KEEP_DAYS,
// and copies into the new .next/static every file a kept entry lists that the new
// build does not already have. Files of expired builds are simply not copied, so
// the image does not grow without bound.
//
// The same file lives in apps/admin-ui/scripts and apps/website/scripts (both images
// build from the repository root, but each copies only its own app folder); a test
// asserts the two copies are identical.
// See docs/ops/next-skew-protection.md.
//
// Usage:
//   node scripts/merge-static-history.mjs --previous /prev-static --current .next/static \
//     --build-id <sha> [--keep-builds 5] [--keep-days 7] [--max-builds 250]

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANIFEST_NAME = 'skew-history.json';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Every file under dir as a forward-slash relative path, the manifest itself excluded. */
export function listFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        const rel = relative(dir, full).split(sep).join('/');
        if (rel !== MANIFEST_NAME) out.push(rel);
      }
    }
  };
  walk(dir);
  return out.sort();
}

function readManifest(dir) {
  const file = join(dir, MANIFEST_NAME);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed?.builds) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Pure retention rule. builds are newest first. A build is kept when it is among the
 * newest keepBuilds OR was built within keepDays; maxBuilds is a hard cap on top.
 */
export function selectRetained(builds, { now, keepBuilds = 5, keepDays = 7, maxBuilds = 250 }) {
  const kept = [];
  const dropped = [];
  builds.forEach((b, i) => {
    const young = now - Date.parse(b.builtAt) <= keepDays * DAY_MS;
    if ((i < keepBuilds || young) && kept.length < maxBuilds) kept.push(b);
    else dropped.push({ ...b, young });
  });
  return { kept, dropped };
}

/**
 * Merges previousDir into currentDir in place and writes the new manifest.
 * Returns a summary for the build log and the tests.
 */
export function mergeStaticHistory({ previousDir, currentDir, buildId, now = Date.now(), keepBuilds, keepDays, maxBuilds }) {
  const currentFiles = listFiles(currentDir);
  const builtAt = new Date(now).toISOString();
  const current = { buildId, builtAt, files: currentFiles };

  let previousBuilds = [];
  const manifest = readManifest(previousDir);
  if (manifest) {
    previousBuilds = manifest.builds;
  } else {
    // An image from before this script (or a damaged manifest): adopt its files as one
    // build dated now, so they stay for the full retention period from here on.
    const legacyFiles = listFiles(previousDir);
    if (legacyFiles.length) previousBuilds = [{ buildId: 'legacy', builtAt, files: legacyFiles }];
  }
  // A rebuild of the same commit replaces its own older entry.
  previousBuilds = previousBuilds.filter((b) => b.buildId !== buildId);

  const { kept, dropped } = selectRetained([current, ...previousBuilds], { now, keepBuilds, keepDays, maxBuilds });

  const present = new Set(currentFiles);
  let copied = 0;
  let missing = 0;
  for (const b of kept.slice(1)) {
    for (const rel of b.files) {
      if (present.has(rel)) continue;
      const from = join(previousDir, ...rel.split('/'));
      if (!existsSync(from)) {
        missing += 1;
        continue;
      }
      const to = join(currentDir, ...rel.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
      present.add(rel);
      copied += 1;
    }
  }

  mkdirSync(currentDir, { recursive: true });
  writeFileSync(join(currentDir, MANIFEST_NAME), JSON.stringify({ version: 1, builds: kept }, null, 0) + '\n');
  return {
    buildId,
    keptBuilds: kept.map((b) => b.buildId),
    droppedBuilds: dropped.map((b) => b.buildId),
    droppedYoung: dropped.filter((b) => b.young).map((b) => b.buildId),
    copied,
    missing,
    totalFiles: present.size,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!key) continue;
    args[key] = argv[i + 1];
  }
  return args;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.current || !args['build-id']) {
    console.error('usage: merge-static-history.mjs --previous <dir> --current <dir> --build-id <id>');
    process.exit(2);
  }
  const num = (v, d) => (v === undefined ? d : Number(v));
  const summary = mergeStaticHistory({
    previousDir: args.previous || '/nonexistent',
    currentDir: args.current,
    buildId: args['build-id'],
    keepBuilds: num(args['keep-builds'] ?? process.env.SKEW_KEEP_BUILDS, 5),
    keepDays: num(args['keep-days'] ?? process.env.SKEW_KEEP_DAYS, 7),
    maxBuilds: num(args['max-builds'] ?? process.env.SKEW_MAX_BUILDS, 250),
  });
  console.log(
    `[skew] build ${summary.buildId}: kept ${summary.keptBuilds.length} build(s) [${summary.keptBuilds.join(', ')}], ` +
      `copied ${summary.copied} old asset(s), ${summary.totalFiles} file(s) in total`,
  );
  if (summary.droppedBuilds.length) console.log(`[skew] expired: ${summary.droppedBuilds.join(', ')}`);
  if (summary.droppedYoung.length) {
    console.warn(`[skew] WARNING: the max-builds cap dropped builds younger than the retention period: ${summary.droppedYoung.join(', ')}`);
  }
  if (summary.missing) console.warn(`[skew] WARNING: ${summary.missing} file(s) listed in the history were not in the previous image`);
}
