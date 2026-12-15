// scripts/ops/functions-roll.sh against a fake kubectl and a fake deploy probe (nothing reaches a cluster or the site).
//   node --test scripts/ops/functions-roll.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.join(import.meta.dirname, 'functions-roll.sh');
const D1 = `sha256:${'a'.repeat(64)}`;
const D2 = `sha256:${'b'.repeat(64)}`;

function sandbox({ failStatusFor = '', probeBad = 0 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fn-roll-'));
  const log = path.join(dir, 'kubectl.log');
  const kubeconfig = path.join(dir, 'kubeconfig');
  writeFileSync(kubeconfig, 'apiVersion: v1\nkind: Config\n');
  // Fake kubectl: logs its arguments; `rollout status` of $FAIL_FOR fails once (then the undo's status passes).
  writeFileSync(
    path.join(dir, 'kubectl'),
    `#!/usr/bin/env bash\necho "$*" >> "${log}"\nif [[ "$*" == *"rollout status deployment/${failStatusFor}"* ]] && [ -n "${failStatusFor}" ] && [ ! -f "${dir}/failed" ]; then touch "${dir}/failed"; exit 1; fi\nexit 0\n`,
  );
  chmodSync(path.join(dir, 'kubectl'), 0o755);
  const probe = path.join(dir, 'probe.sh');
  writeFileSync(probe, `#!/usr/bin/env bash\nif [ "$1" = start ]; then echo started > "$2"; sleep 30; else echo "3 answers"; echo "not 2xx/3xx: ${probeBad}"; fi\n`);
  chmodSync(probe, 0o755);
  const run = (args, env = {}) =>
    spawnSync('bash', [script, ...args], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FN_ROLL_PROBE_SCRIPT: probe, FN_ROLL_BASELINE: '0', FN_ROLL_PROBE_SETTLE: '0', KUBECONFIG: '/nonexistent/should-not-be-used', ...env },
      encoding: 'utf8',
      timeout: 20_000,
    });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  return { dir, kubeconfig, run, calls };
}

test('refuses without an explicit kubeconfig and both digests, or with a tag, or another namespace', () => {
  const s = sandbox();
  const cases = [
    [],
    ['--router-digest', D1, '--egress-digest', D1],
    ['--kubeconfig', '/nope', '--router-digest', D1, '--egress-digest', D1],
    ['--kubeconfig', s.kubeconfig, '--egress-digest', D1],
    ['--kubeconfig', s.kubeconfig, '--router-digest', 'latest', '--egress-digest', D1],
    ['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1, '--runtime-digest', 'v1'],
    ['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1, '--namespace', 'nfyio-app'],
    ['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1, '--namespace', 'basefyio-fn-sandboxes'],
  ];
  for (const args of cases) {
    const r = s.run(args);
    assert.equal(r.status, 64, `${args.join(' ')} -> ${r.status} ${r.stderr}`);
  }
  assert.deepEqual(s.calls(), [], 'kubectl is never called on a refusal');
});

test('rolls egress then router by digest, runtime image in the same router rollout, with the given kubeconfig only', () => {
  const s = sandbox();
  const r = s.run(['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D2, '--runtime-digest', D1]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const calls = s.calls();
  assert.ok(calls.every((c) => c.startsWith(`--kubeconfig ${s.kubeconfig} -n basefyio-fn-system `)), calls.join('\n'));
  const ops = calls.map((c) => c.replace(`--kubeconfig ${s.kubeconfig} -n basefyio-fn-system `, ''));
  const iEgress = ops.indexOf(`set image deployment/fn-egress egress=ghcr.io/talyaglobal/basefyio-fn-router@${D2}`);
  const iRouter = ops.indexOf(`set image deployment/fn-router router=ghcr.io/talyaglobal/basefyio-fn-router@${D1}`);
  assert.ok(iEgress >= 0 && iRouter > iEgress, ops.join('\n'));
  assert.ok(ops.indexOf('rollout pause deployment/fn-router') < iRouter);
  assert.ok(ops.includes(`set env deployment/fn-router -c router FN_K8S_IMAGE=ghcr.io/talyaglobal/basefyio-fn-runtime@${D1}`));
  assert.ok(ops.indexOf('rollout resume deployment/fn-router') > iRouter);
  assert.ok(ops.some((o) => o.startsWith('rollout status deployment/fn-router')));
  assert.match(r.stdout, /not 2xx\/3xx: 0/);
});

test('a rollout that does not finish is undone, the router is left alone, exit 1', () => {
  const s = sandbox({ failStatusFor: 'fn-egress' });
  const r = s.run(['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1]);
  assert.equal(r.status, 1);
  const ops = s.calls().join('\n');
  assert.match(ops, /rollout undo deployment\/fn-egress/);
  assert.doesNotMatch(ops, /deployment\/fn-router router=/);
});

test('an error answer during the roll is reported with exit 2', () => {
  const s = sandbox({ probeBad: 3 });
  const r = s.run(['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1]);
  assert.equal(r.status, 2);
});

test('--dry-run prints the plan and calls nothing', () => {
  const s = sandbox();
  const r = s.run(['--kubeconfig', s.kubeconfig, '--router-digest', D1, '--egress-digest', D1, '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set image deployment\/fn-router/);
  assert.deepEqual(s.calls(), []);
});
