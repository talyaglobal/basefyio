import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validatePlatformPassword } from '../password-policy';

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');
const RULE = { length: 'min_length', uppercase: 'uppercase', lowercase: 'lowercase', number: 'number', punctuation: 'punctuation' } as const;

/** Inputs and the first rule they break. Checked against the API's own DTOs when the table was written. */
const table: Array<[string, keyof typeof RULE | null]> = [
  ['Passw0rd!x', null],
  ['Passw0rd', 'punctuation'],
  ['passw0rd!', 'uppercase'],
  ['PASSW0RD!', 'lowercase'],
  ['Password!', 'number'],
  ['Pw0rd!x', 'length'],
  ['', 'length'],
  // Punctuation is ASCII only: these used to enable "Sign up" and were then refused.
  ...['§', '€', '£', '¿', '“', '…', '–', '。', '！', 'é', '\u0131', ' ', '\t', '\u00a0', '😀'].map((c): [string, 'punctuation'] => [`Passw0rdx${c}`, 'punctuation']),
  // Every ASCII sign counts.
  ...[...'!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'].map((c): [string, null] => [`Passw0rd${c}`, null]),
  // Letters and digits are ASCII only as well.
  ['Éassw0rd!', 'uppercase'],
  ['PASSWé0RD!', 'lowercase'],
  ['Password٣!', 'number'],
  // Length in characters, not in UTF-16 units.
  ['Aa1!😀😀', 'length'],
  ['Aa1!😀😀😀😀', null],
  ['Aa1!❤️❤️', 'length'],
];

describe('password rules of the pages and of the API', () => {
  it.each(table)('%j', (password, problem) => {
    expect(validatePlatformPassword(password)).toBe(problem);
  });

  it.each(['signup', 'reset-password', 'change-password'])('has the patterns of %s.dto.ts', (dto) => {
    const source = read(`../platform-api/src/modules/auth/dto/${dto}.dto.ts`);
    const rules = [...source.matchAll(/@Matches\(\/(.+?)\/, passwordRule\('(\w+)'\)\)/g)].map(([, pattern, rule]) => [new RegExp(pattern), rule] as const);
    expect(rules.map(([, rule]) => rule)).toEqual(['uppercase', 'lowercase', 'number', 'punctuation']);
    expect(source).toContain('@MinLength(PASSWORD_MIN_LENGTH');
    expect(read('../platform-api/src/common/errors/auth-errors.ts')).toContain('PASSWORD_MIN_LENGTH = 8;');
    for (const [password, problem] of table) {
      if (problem === 'length') continue;
      const broken = rules.find(([pattern]) => !pattern.test(password))?.[1] ?? null;
      expect([password, problem && RULE[problem]]).toEqual([password, broken]);
    }
  });

  it.each(['signup', 'reset-password', 'set-new-password'])('is the only rule of app/%s', (page) => {
    const source = read(`app/${page}/page.tsx`);
    expect(source).toContain('validatePlatformPassword(');
    expect(source).not.toMatch(/\/\[(A-Z|a-z|0-9|\^A-Za-z0-9)\]\//);
  });
});

it('limits both names on the sign-up form like the API', () => {
  const page = read('app/signup/page.tsx');
  for (const field of ['firstName', 'lastName']) {
    expect(page.slice(page.indexOf(`id="${field}"`)).split('/>')[0]).toContain('maxLength={100}');
  }
  expect(read('../platform-api/src/modules/auth/dto/signup.dto.ts').match(/@MaxLength\(100\)/g)).toHaveLength(2);
});
