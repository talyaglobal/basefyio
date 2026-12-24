import { describe, expect, it } from 'vitest';
import { resultLines } from './db.js';

describe('db execute output', () => {
  it('prints json as JSON and NULL as an empty cell', () => {
    expect(resultLines([{ id: 1, js: { a: [1] } }, { id: 22, js: null }])).toEqual([
      'id  js       ',
      '──  ─────────',
      '1   {"a":[1]}',
      '22           ',
    ]);
  });
});
