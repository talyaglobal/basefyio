import { rowsPerBatch } from './data-import.processor';

describe('rowsPerBatch', () => {
  it('stays within the 65,535 parameters of one statement', () => {
    expect(rowsPerBatch(10)).toBe(500);
    for (const columns of [131, 132, 200, 1600]) expect(rowsPerBatch(columns) * columns).toBeLessThanOrEqual(65_535);
    expect(rowsPerBatch(1600)).toBeGreaterThan(0);
  });
});
