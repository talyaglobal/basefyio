import { describe, expect, it } from 'vitest';
import { parseRunInput } from '../flow-input';

describe('parseRunInput', () => {
  it('sends no input for blank text', () => {
    expect(parseRunInput('')).toEqual({ input: undefined, error: null });
    expect(parseRunInput('  \n ')).toEqual({ input: undefined, error: null });
  });

  it('parses any JSON value', () => {
    expect(parseRunInput('{ "who": "world", "n": 2 }').input).toEqual({ who: 'world', n: 2 });
    expect(parseRunInput('[1,2]').input).toEqual([1, 2]);
    expect(parseRunInput('"text"').input).toBe('text');
    expect(parseRunInput('0').input).toBe(0);
  });

  it('refuses text that is not JSON and says why', () => {
    for (const text of ['{who: "world"}', '{"who":"world",}', 'hello']) {
      const result = parseRunInput(text);
      expect(result.input).toBeUndefined();
      expect(result.error).toMatch(/^The input is not valid JSON: /);
    }
  });
});
