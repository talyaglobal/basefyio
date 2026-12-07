import { describe, expect, it } from 'vitest';
import { branchProgressStep } from '../branch-progress';

describe('branch create progress (#297)', () => {
  it('names the step the server is on while the dialog waits', () => {
    expect(branchProgressStep(0)).toMatch(/database/);
    expect(branchProgressStep(12)).toMatch(/authentication/);
    expect(branchProgressStep(40)).toMatch(/starting the copy/);
    expect(branchProgressStep(90)).toMatch(/few minutes/);
  });
});
