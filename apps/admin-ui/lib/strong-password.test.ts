import { describe, expect, it, vi } from 'vitest';
import { strongPassword } from './strong-password';

describe('strongPassword', () => {
  it('has the asked length and every character class', () => {
    for (let i = 0; i < 200; i++) {
      const pw = strongPassword(16, '!@#');
      expect(pw).toHaveLength(16);
      for (const cls of [/[a-z]/, /[A-Z]/, /\d/, /[!@#]/]) expect(pw).toMatch(cls);
      expect(pw).not.toMatch(/\s/);
    }
  });

  it('never uses the predictable generator', () => {
    const weak = vi.spyOn(Math, 'random');
    strongPassword(24, '-_.~');
    expect(weak).not.toHaveBeenCalled();
    weak.mockRestore();
  });
});
