import { describe, expect, it } from 'vitest';
import { reconciliationRows } from '../usage-reconciliation';

const metered = { apiRequests: 0, bandwidthBytes: 0 };
const project = { projectId: 'p1' } as never;

describe('Project costs reconciliation rows (#180, #69)', () => {
  it('still draws the table when every project is in the trash, so the Usage card has a row that explains it', () => {
    const r = reconciliationRows({
      projects: [],
      metered,
      reconciliation: {
        team: { apiRequests: 679, bandwidthBytes: 4096, storageBytes: 0, dbSizeBytes: 0 },
        rows: { apiRequests: 0, bandwidthBytes: 0, storageBytes: 0, dbSizeBytes: 0 },
        inactive: { projects: 2, apiRequests: 600, bandwidthBytes: 4096 },
        other: { apiRequests: 79, bandwidthBytes: 0 },
      },
    });
    expect(r).toMatchObject({ showTable: true, hasInactive: true, hasOther: true, otherRequests: 79 });
  });

  it('shows the empty state only when nothing at all needs explaining', () => {
    const r = reconciliationRows({
      projects: [],
      metered,
      reconciliation: {
        team: { apiRequests: 0, bandwidthBytes: 0, storageBytes: 0, dbSizeBytes: 0 },
        rows: { apiRequests: 0, bandwidthBytes: 0, storageBytes: 0, dbSizeBytes: 0 },
        inactive: { projects: 0, apiRequests: 0, bandwidthBytes: 0 },
        other: { apiRequests: 0, bandwidthBytes: 0 },
      },
    });
    expect(r.showTable).toBe(false);
  });

  it('falls back to the Usage card minus the metered rows for an API without reconciliation', () => {
    const r = reconciliationRows(
      { projects: [project], metered: { apiRequests: 30_590, bandwidthBytes: 320 }, reconciliation: null },
      { apiRequests: 42_156, bandwidthBytes: 426 },
    );
    expect(r).toMatchObject({ showTable: true, hasInactive: false, otherRequests: 11_566, otherBytes: 106 });
  });

  it('never reports negative other usage', () => {
    const r = reconciliationRows(
      { projects: [project], metered: { apiRequests: 10, bandwidthBytes: 10 } },
      { apiRequests: 5, bandwidthBytes: 5 },
    );
    expect(r).toMatchObject({ hasOther: false, otherRequests: 0, otherBytes: 0 });
  });
});
