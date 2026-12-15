#!/usr/bin/env node
/**
 * Functions backfill (roadmap Stage 19, run at the Stage 21 GA gate only): turn the Functions project switch on for
 * existing projects, in batches. DRY RUN BY DEFAULT: nothing is written without --apply.
 *
 *   DATABASE_URL=postgres://... node scripts/ops/functions-enable-projects.mjs                 # dry run: prints the plan
 *   DATABASE_URL=postgres://... node scripts/ops/functions-enable-projects.mjs --apply --batch 50 --pause-ms 5000
 *
 * Options:
 *   --apply            write (default: dry run)
 *   --batch N          projects per batch (default 50, 1-500)
 *   --pause-ms N       pause between batches (default 5000)
 *   --limit N          at most N projects in this run (default: all)
 *   --free-cap N       Functions projects one account may hold across its Free teams (default 2, as EDGE_FREE_PROJECTS_PER_ACCOUNT)
 *   --psql CMD         how to reach Postgres (default: psql "$DATABASE_URL")
 *
 * Rules (the same as the API, functions-plans.service.ts):
 *   - only ACTIVE projects whose switch is not on and that are not suspended by ROOT;
 *   - only teams whose plan includes Functions (free, pro, business, enterprise, legacy, `features.enterprise`, or an
 *     explicit `features.edge_functions: true`; `features.edge_functions: false` is never enabled; a team without a
 *     subscription counts as Free);
 *   - Free-tier accounts (a team's first owner) get at most --free-cap projects, oldest first, counting what they
 *     already have on (pool-fill rule).
 * Each write is one statement per batch on the JSON column (jsonb_set, other module keys untouched), re-checks the
 * suspension and the switch in its WHERE, and adds one `functions.switch_on` audit row per project.
 * Nothing here touches billing.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const FUNCTIONS_PLAN_NAMES = ['free', 'pro', 'business', 'enterprise', 'legacy'];
const PAID_NAMES = ['pro', 'business', 'enterprise', 'legacy'];

export function parseArgs(argv) {
  const o = { apply: false, batch: 50, pauseMs: 5000, limit: Infinity, freeCap: 2, psql: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = () => {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0) throw new Error(`${a} needs a non-negative number`);
      return Math.floor(v);
    };
    if (a === '--apply') o.apply = true;
    else if (a === '--dry-run') o.apply = false;
    else if (a === '--batch') o.batch = Math.max(1, Math.min(500, num()));
    else if (a === '--pause-ms') o.pauseMs = num();
    else if (a === '--limit') o.limit = num();
    else if (a === '--free-cap') o.freeCap = num();
    else if (a === '--psql') o.psql = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

export function planIncludesFunctions(name, features) {
  const f = features && typeof features === 'object' ? features : {};
  if (f.edge_functions === true) return true;
  if (f.edge_functions !== undefined) return false;
  if (f.enterprise === true) return true;
  return FUNCTIONS_PLAN_NAMES.includes(String(name ?? '').toLowerCase());
}

export function isFreeTier(name, features) {
  const f = features && typeof features === 'object' ? features : {};
  if (f.edge_functions_paid_pool === true || f.enterprise === true) return false;
  return !PAID_NAMES.includes(String(name ?? '').toLowerCase());
}

/**
 * Which projects to enable. `rows`: every non-deleted project with
 *   { id, status, createdAt, switchOn, suspended, planName (null = no subscription), features, accountId }.
 */
export function planBackfill(rows, { freeCap = 2, limit = Infinity } = {}) {
  const freeUsed = new Map();
  for (const r of rows) {
    const plan = r.planName == null ? 'free' : r.planName;
    if (r.switchOn && r.accountId && isFreeTier(plan, r.features)) freeUsed.set(r.accountId, (freeUsed.get(r.accountId) ?? 0) + 1);
  }
  const enable = [];
  const skipped = { notActive: 0, alreadyOn: 0, suspended: 0, planExcluded: 0, freeCap: 0, limit: 0 };
  const sorted = [...rows].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const r of sorted) {
    const plan = r.planName == null ? 'free' : r.planName;
    if (r.switchOn) skipped.alreadyOn++;
    else if (r.status !== 'ACTIVE') skipped.notActive++;
    else if (r.suspended) skipped.suspended++;
    else if (!planIncludesFunctions(plan, r.features)) skipped.planExcluded++;
    else if (isFreeTier(plan, r.features) && (!r.accountId || (freeUsed.get(r.accountId) ?? 0) >= freeCap)) skipped.freeCap++;
    else if (enable.length >= limit) skipped.limit++;
    else {
      enable.push(r.id);
      if (isFreeTier(plan, r.features)) freeUsed.set(r.accountId, (freeUsed.get(r.accountId) ?? 0) + 1);
    }
  }
  return { enable, skipped };
}

export function batches(ids, size) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

const UUID = /^[0-9a-f-]{36}$/i;

/** One statement per batch: switch on where still off and not suspended, and one audit row per project changed. */
export function batchSql(ids) {
  for (const id of ids) if (!UUID.test(id)) throw new Error(`not a project id: ${id}`);
  const list = ids.map((id) => `'${id}'`).join(',');
  return `WITH changed AS (
  UPDATE "projects"
     SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, '{edge_functions}', 'true'::jsonb, true)
   WHERE "id" IN (${list})
     AND "status"::text = 'ACTIVE'
     AND NOT (jsonb_typeof("modules") = 'object' AND "modules" ? 'edge_functions_suspended')
     AND COALESCE("modules"->>'edge_functions', '') <> 'true'
  RETURNING "id"
)
INSERT INTO "audit_logs" ("id", "trace_id", "actor_user_id", "actor_role", "action", "resource_type", "resource_id", "severity", "success", "metadata_json")
SELECT gen_random_uuid()::text, gen_random_uuid()::text, 'system:functions-backfill', 'SYSTEM', 'functions.switch_on', 'edge_function', "id", 'MEDIUM', true,
       jsonb_build_object('projectId', "id", 'via', 'system', 'source', 'scripts/ops/functions-enable-projects.mjs')
  FROM changed
RETURNING "resource_id";`;
}

const SELECT_SQL = `SELECT json_build_object(
  'id', p.id, 'status', p.status::text, 'createdAt', p.created_at,
  'switchOn', COALESCE(p.modules->>'edge_functions', '') = 'true',
  'suspended', jsonb_typeof(p.modules) = 'object' AND p.modules ? 'edge_functions_suspended',
  'planName', pl.name, 'features', pl.features,
  'accountId', (SELECT m.user_id FROM team_members m WHERE m.team_id = p.team_id AND m.role::text = 'OWNER' ORDER BY m.created_at ASC LIMIT 1)
)
FROM projects p
LEFT JOIN subscriptions s ON s.team_id = p.team_id
LEFT JOIN plans pl ON pl.id = s.plan_id
WHERE p.status::text <> 'DELETED';`;

function runPsql(cmd, sql) {
  const r = spawnSync('bash', ['-c', `${cmd} -X -q -At -v ON_ERROR_STOP=1`], { input: sql, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr || r.stdout}`);
  return r.stdout.split('\n').filter(Boolean);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const cmd = o.psql ?? (process.env.DATABASE_URL ? `psql "$DATABASE_URL"` : null);
  if (!cmd) throw new Error('Set DATABASE_URL or pass --psql');
  const rows = runPsql(cmd, SELECT_SQL).map((l) => JSON.parse(l));
  const { enable, skipped } = planBackfill(rows, { freeCap: o.freeCap, limit: o.limit });
  const groups = batches(enable, o.batch);
  console.log(`${o.apply ? 'APPLY' : 'DRY RUN'}: ${rows.length} projects read; ${enable.length} to enable in ${groups.length} batches of up to ${o.batch}.`);
  console.log(`Skipped: ${JSON.stringify(skipped)}`);
  if (!o.apply) {
    for (const [i, g] of groups.entries()) console.log(`batch ${i + 1}: ${g.join(' ')}`);
    console.log('Nothing was written. Re-run with --apply to enable.');
    return;
  }
  let done = 0;
  for (const [i, g] of groups.entries()) {
    const changed = runPsql(cmd, batchSql(g));
    done += changed.length;
    console.log(`batch ${i + 1}/${groups.length}: ${changed.length} of ${g.length} enabled (total ${done})`);
    if (i < groups.length - 1 && o.pauseMs > 0) await new Promise((r) => setTimeout(r, o.pauseMs));
  }
  console.log(`Done: ${done} projects enabled.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
