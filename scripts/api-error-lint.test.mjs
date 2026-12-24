// Tests for scripts/api-error-lint.mjs. Run: node --test scripts/api-error-lint.test.mjs
// Needs the typescript package of an app (npm ci in apps/admin-ui).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareCounts, compareWithCatalog, icuPieces, main, moduleOf, scan } from './api-error-lint.mjs';

const FILE = 'modules/things/things.service.ts';
const read = (source) => scan([{ file: FILE, source }]);
const uncoded = (source) => read(source).uncoded.map((u) => u.text);
const config = { REWORDED: {} };
const problems = (source, catalog) => compareWithCatalog(read(source).coded, catalog, config);

test('a text without a code counts, whatever way it is written', () => {
  assert.deepEqual(uncoded("throw new NotFoundException('Thing not found');"), ["'Thing not found'"]);
  assert.deepEqual(uncoded('throw new BadRequestException(`No ${name}`);'), ['`No ${name}`']);
  assert.deepEqual(uncoded('throw new ConflictException(message);'), ['message']);
  assert.deepEqual(uncoded('throw new ForbiddenException();'), ['ForbiddenException()']);
  assert.deepEqual(uncoded("throw new BadRequestException({ statusCode: 400, message: 'No' });").length, 1);
});

test('a text with a code does not', () => {
  assert.deepEqual(uncoded("throw new NotFoundException(coded('THING_NOT_FOUND', 'Thing not found'));"), []);
  assert.deepEqual(uncoded("throw new ConflictException({ code: 'thing_taken', message: 'Taken' });"), []);
  assert.deepEqual(uncoded("throw new BadRequestException(codedBody(coded('A', 'b'), { resource: 'x' }));"), []);
  assert.deepEqual(uncoded('throw new BadRequestException(err.refusal);'), []);
  assert.deepEqual(uncoded("throw new Error('for the log');"), []);
});

test('each side of a condition is a text of its own', () => {
  const r = read("throw new BadRequestException(a ? coded('A', 'one') : 'two');");
  assert.equal(r.exceptions, 2);
  assert.deepEqual(r.uncoded.map((u) => u.text), ["'two'"]);
});

test('a validation rule with a text of its own needs a code in its context', () => {
  assert.equal(uncoded("class A { @Matches(/a/, { message: 'Only a' }) x: string; }").length, 1);
  assert.equal(uncoded("class A { @Matches(/a/, { message: 'Only a', context: { code: 'ONLY_A' } }) x: string; }").length, 0);
});

test('the catalog must have the code, the same text and only arguments the details give', () => {
  const src = 'throw new NotFoundException(coded("THING_NOT_FOUND", `Thing "${dto.name}" not found`, { name: dto.name }));';
  assert.deepEqual(problems(src, { THING_NOT_FOUND: 'Thing "{name}" not found' }), []);
  assert.match(problems(src, {})[0], /no message/);
  assert.match(problems(src, { THING_NOT_FOUND: 'Thing "{name}" is gone' })[0], /another text/);
  assert.match(problems(src, { THING_NOT_FOUND: 'Thing "{thing}" not found' })[0], /needs thing/);
  // A select has sentences of its own.
  assert.deepEqual(problems(src, { THING_NOT_FOUND: '{name, select, a {A} other {B}}' }), []);
});

test('a constant in a text may be an argument or spelled out', () => {
  const src = "const LIMIT_TEXT = 'three'; throw new BadRequestException(coded('MANY', `At most ${LIMIT_TEXT}`, { max: LIMIT_TEXT }));";
  assert.deepEqual(problems(src, { MANY: 'At most {max}' }), []);
  assert.deepEqual(problems(src, { MANY: 'At most three' }), []);
  assert.equal(problems(src, { MANY: 'At most four' }).length, 1);
});

test('icuPieces reads quotes, arguments and leaves plurals out', () => {
  assert.deepEqual(icuPieces("it''s {n, number} '{'x'}'"), ["it's ", { arg: 'n' }, ' {x}']);
  assert.equal(icuPieces('{n, plural, one {#} other {#}}'), null);
});

test('modules and counts', () => {
  assert.equal(moduleOf('modules/storage/s3/keys.ts'), 'modules/storage');
  assert.equal(moduleOf('common/guards/a.ts'), 'common/guards');
  const { raised, lowered } = compareCounts({ a: 2, b: 1 }, { a: 1, b: 2 });
  assert.deepEqual([raised[0].name, lowered[0].name], ['a', 'b']);
});

test('the baseline: missing, met, raised, out of date', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'api-error-lint-'));
  const write = (f, text) => (fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }), fs.writeFileSync(path.join(root, f), text));
  const cfg = { SOURCE: 'src', CATALOGS: ['en.json'], BASELINE_FILE: 'baseline.json', TEST_FILE: /\.spec\.ts$/, REWORDED: {} };
  const silent = { root, config: cfg, log: () => {}, err: () => {} };
  try {
    write('en.json', '{}');
    write('src/modules/a/a.ts', "throw new NotFoundException('x');");
    write('src/modules/a/a.spec.ts', "throw new NotFoundException('not counted');");
    assert.equal(main([], silent), 1);
    assert.equal(main(['--update-baseline'], silent), 0);
    assert.equal(main([], silent), 0);
    write('src/modules/a/b.ts', "throw new NotFoundException('y');");
    assert.equal(main([], silent), 1);
    assert.equal(main(['--update-baseline'], silent), 1, 'a raise is refused');
    fs.rmSync(path.join(root, 'src/modules/a/b.ts'));
    fs.rmSync(path.join(root, 'src/modules/a/a.ts'));
    assert.equal(main([], silent), 1, 'a drop must be recorded');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
