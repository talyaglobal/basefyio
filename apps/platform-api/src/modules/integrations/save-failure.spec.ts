import { saveFailure } from './save-failure';

describe('saveFailure', () => {
  it('keeps the English list in order and gives both groups apart', () => {
    expect(saveFailure([{ key: 'A', reason: 'refused' }, { key: 'B' }, { key: 'C', reason: 'HTTP 500' }])).toEqual({
      reason: 'A (refused); B (no value available on this project); C (HTTP 500)',
      kind: 'both',
      missing: 'B',
      failed: 'A (refused); C (HTTP 500)',
    });
  });

  it('names the group when there is only one', () => {
    expect(saveFailure([{ key: 'A' }, { key: 'B' }])).toMatchObject({ kind: 'missing', missing: 'A, B' });
    expect(saveFailure([{ key: 'A', reason: 'refused' }])).toMatchObject({ kind: 'failed', failed: 'A (refused)' });
  });
});
