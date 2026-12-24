import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, judgeAnonymous, plan, routesOf } from './routes.mjs';

const src = fileURLToPath(new URL('../../apps/platform-api/src', import.meta.url));
const calls = plan(src, { projectId: 'PID', teamId: 'TID' });
const find = (route) => calls.find((c) => c.route === route);

test('reads the routes of every controller in a file', () => {
  const source = `@Controller('a')\nclass A { @Get() x(){} @Get('b/:id') y(){} @Post('c') z(){} }\n@Controller({ path: 'd' }) class D { @Get('e') x(){} }\n@Controller() class E { @Get('f') x(){} }`;
  assert.deepEqual(routesOf(source), ['a', 'a/b/:id', 'd/e', 'f']);
});

test('fills in our own project and team and leaves out what needs another id', () => {
  assert.equal(find('projects/:id/backups').path, 'projects/PID/backups');
  assert.equal(find('teams/:id/members').path, 'teams/TID/members');
  assert.ok(calls.length > 200);
  assert.ok(calls.every((c) => !/[:*]/.test(c.path)));
});

test('never calls a download, a stream or a link from a mail', () => {
  for (const r of ['projects/:id/backups/download', 'auth/me/export', 'realtime/stream', 'mail/unsubscribe', 'projects/:projectId/rag/search']) assert.ok(find(r).skip, r);
});

test('treats the whole admin side as staff only', () => {
  for (const c of calls.filter((c) => c.route.startsWith('admin/'))) assert.ok(c.staff, c.route);
  assert.equal(find('billing/plans').staff, false);
});

test('fails on 5xx, on no answer and on a staff route that lets a normal account in', () => {
  assert.equal(judge({ staff: false }, { status: 500 })[0], 'FAIL');
  assert.equal(judge({ staff: false }, { status: 0 })[0], 'FAIL');
  assert.equal(judge({ staff: true }, { status: 200 })[0], 'FAIL');
  assert.equal(judge({ staff: true }, { status: 400 })[0], 'FAIL');
  assert.equal(judge({ staff: true }, { status: 403 })[0], 'PASS');
  assert.equal(judge({ staff: false }, { status: 400 })[0], 'PASS');
  assert.equal(judge({ staff: false }, { status: 503, code: 'FEATURE_NOT_AVAILABLE' })[0], 'SKIP');
  assert.equal(judge({ staff: false }, { status: 503 })[0], 'FAIL');
});

test('without a sign-in only a route on the public list may answer', () => {
  assert.equal(judgeAnonymous({ route: 'projects/:id' }, { status: 200 })[0], 'FAIL');
  assert.equal(judgeAnonymous({ route: 'projects/:id' }, { status: 302 })[0], 'FAIL');
  assert.equal(judgeAnonymous({ route: 'projects/:id' }, { status: 401 })[0], 'PASS');
  assert.equal(judgeAnonymous({ route: 'billing/plans' }, { status: 200 })[0], 'PASS');
  assert.equal(judgeAnonymous({ route: 'billing/plans/x' }, { status: 200 })[0], 'FAIL');
  assert.equal(judgeAnonymous({ route: 'health' }, { status: 500 })[0], 'FAIL');
});

test('the public key opens only its own part of the data API', () => {
  const c = { route: 'rest/v1/embeddings/status' };
  assert.equal(judgeAnonymous(c, { status: 200 }, true)[0], 'PASS');
  assert.equal(judgeAnonymous(c, { status: 200 })[0], 'FAIL');
  assert.equal(judgeAnonymous({ route: 'sql/history' }, { status: 200 }, true)[0], 'FAIL');
  assert.equal(judgeAnonymous({ route: 'projects/:projectId/api-keys' }, { status: 200 }, true)[0], 'FAIL');
});
