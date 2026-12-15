import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed, mintEgressToken, sha256Hex, signRequest, UNSIGNED_PAYLOAD, validHostPattern, verifyEgressToken, verifyRequest } from '../src/fn-wire.ts';
import { runtimeFor } from '../src/router.ts';

const KEY = 'k'.repeat(32);

test('a signed request verifies; a wrong key, a changed path or body hash, and a stale or future timestamp do not', () => {
  const h = signRequest(KEY, 'PUT', '/v1/fn/p/f', sha256Hex('body'));
  assert.deepEqual(verifyRequest(KEY, 'PUT', '/v1/fn/p/f', h), { ok: true, bodyHash: sha256Hex('body') });
  assert.equal(verifyRequest('x'.repeat(32), 'PUT', '/v1/fn/p/f', h).ok, false);
  assert.equal(verifyRequest(KEY, 'PUT', '/v1/fn/p/g', h).ok, false);
  assert.equal(verifyRequest(KEY, 'POST', '/v1/fn/p/f', h).ok, false);
  assert.equal(verifyRequest(KEY, 'PUT', '/v1/fn/p/f', { ...h, 'x-bf-body-sha256': sha256Hex('other') }).ok, false);
  const stale = signRequest(KEY, 'GET', '/x', UNSIGNED_PAYLOAD, Date.now() - 120_000);
  assert.deepEqual(verifyRequest(KEY, 'GET', '/x', stale), { ok: false, reason: 'stale' });
  const future = signRequest(KEY, 'GET', '/x', UNSIGNED_PAYLOAD, Date.now() + 120_000);
  assert.deepEqual(verifyRequest(KEY, 'GET', '/x', future), { ok: false, reason: 'stale' });
  assert.deepEqual(verifyRequest(KEY, 'GET', '/x', {}), { ok: false, reason: 'missing' });
  assert.deepEqual(verifyRequest(KEY, 'GET', '/x', { 'x-bf-signature': 't=1,v1=zz', 'x-bf-body-sha256': 'nope' }), { ok: false, reason: 'malformed' });
});

test('egress tokens: signed, project-bound, expiring', () => {
  const x = Math.floor(Date.now() / 1000) + 3600;
  const t = mintEgressToken(KEY, { p: 'proj', h: ['api.stripe.com'], x });
  assert.deepEqual(verifyEgressToken(KEY, t), { p: 'proj', h: ['api.stripe.com'], x });
  // A grant without an expiry is refused (F9).
  assert.equal(verifyEgressToken(KEY, mintEgressToken(KEY, { p: 'proj', h: ['*'] })), null);
  assert.equal(verifyEgressToken('x'.repeat(32), t), null);
  const [body, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'other', h: ['*'] })).toString('base64url');
  assert.equal(verifyEgressToken(KEY, `${forged}.${sig}`), null);
  assert.equal(verifyEgressToken(KEY, `${body}.${'0'.repeat(64)}`), null);
  const expired = mintEgressToken(KEY, { p: 'proj', h: ['*'], x: Math.floor(Date.now() / 1000) - 1 });
  assert.equal(verifyEgressToken(KEY, expired), null);
});

test('host patterns', () => {
  assert.equal(hostAllowed('api.stripe.com', ['*']), true);
  assert.equal(hostAllowed('API.Stripe.com.', ['api.stripe.com']), true);
  assert.equal(hostAllowed('evil.com', ['api.stripe.com']), false);
  assert.equal(hostAllowed('a.googleapis.com', ['*.googleapis.com']), true);
  assert.equal(hostAllowed('googleapis.com', ['*.googleapis.com']), false);
  assert.equal(hostAllowed('evilgoogleapis.com', ['*.googleapis.com']), false);
  assert.equal(validHostPattern('*.example.com'), true);
  assert.equal(validHostPattern('localhost'), false);
  assert.equal(validHostPattern('a b.com'), false);
});

test('a project always maps to the same runtime', () => {
  const urls = ['http://a', 'http://b', 'http://c'];
  for (const p of ['p1', 'p2', 'p3', 'p4']) assert.equal(runtimeFor(p, urls), runtimeFor(p, urls));
  const seen = new Set(Array.from({ length: 50 }, (_, i) => runtimeFor(`p${i}`, urls)));
  assert.equal(seen.size, 3);
});
