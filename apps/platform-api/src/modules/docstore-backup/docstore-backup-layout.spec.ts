import {
  collectionKeys,
  docstoreDatabaseName,
  runIdFor,
  runIdTime,
  selectRunsToDelete,
  summariseRuns,
} from './docstore-backup-layout';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 2, 30, 0);
const idDaysAgo = (d: number) => runIdFor(new Date(NOW - d * DAY));

function objectsFor(runs: { daysAgo: number; complete: boolean }[]): string[] {
  const names: string[] = [];
  for (const r of runs) {
    const id = idDaysAgo(r.daysAgo);
    names.push(`${id}/basefyio-apps/projects.bson.gz`, `${id}/basefyio-apps/projects.metadata.json.gz`);
    if (r.complete) names.push(`${id}/manifest.json`);
  }
  return names;
}

describe('document-store backup layout', () => {
  it('names a run by its UTC start second and reads the time back', () => {
    const id = runIdFor(new Date('2026-11-28T02:30:07.900Z'));
    expect(id).toBe('2026-11-28T023007Z');
    expect(runIdTime(id)).toBe(Date.UTC(2026, 10, 28, 2, 30, 7));
    expect(runIdTime('latest')).toBeNull();
  });

  it('uses the Data Engine database name and mongodump file names', () => {
    expect(docstoreDatabaseName('basefyio-apps')).toBe('basefyio-apps');
    expect(docstoreDatabaseName('a.b c')).toBe('a_b_c');
    expect(collectionKeys('R', 'db', 'a/b%c')).toEqual({
      key: 'R/db/a%2Fb%25c.bson.gz',
      metadataKey: 'R/db/a%2Fb%25c.metadata.json.gz',
    });
  });

  it('groups objects into runs and ignores names outside the layout', () => {
    const runs = summariseRuns([
      ...objectsFor([
        { daysAgo: 1, complete: true },
        { daysAgo: 0, complete: false },
      ]),
      'notes.txt',
      'other/x',
    ]);
    expect(runs.map((r) => [r.id, r.complete])).toEqual([
      [idDaysAgo(0), false],
      [idDaysAgo(1), true],
    ]);
  });

  it('removes complete runs past the retention and keeps the rest', () => {
    const runs = summariseRuns(objectsFor([0, 5, 13, 15, 30].map((d) => ({ daysAgo: d, complete: true }))));
    expect(selectRunsToDelete(runs, NOW, 14).sort()).toEqual([idDaysAgo(15), idDaysAgo(30)].sort());
  });

  it('always keeps the newest complete run, however old', () => {
    const runs = summariseRuns(
      objectsFor([
        { daysAgo: 40, complete: true },
        { daysAgo: 60, complete: true },
        { daysAgo: 1, complete: false },
      ]),
    );
    expect(selectRunsToDelete(runs, NOW, 14)).toEqual([idDaysAgo(60)]);
  });

  it('removes incomplete runs after two days and never counts them as the newest backup', () => {
    const runs = summariseRuns(
      objectsFor([
        { daysAgo: 0.5, complete: false },
        { daysAgo: 3, complete: false },
        { daysAgo: 20, complete: true },
      ]),
    );
    expect(selectRunsToDelete(runs, NOW, 14)).toEqual([idDaysAgo(3)]);
  });

  it('never selects the run it was told to keep and clamps the retention to one day', () => {
    const runs = summariseRuns(
      objectsFor([
        { daysAgo: 0, complete: true },
        { daysAgo: 2, complete: true },
      ]),
    );
    expect(selectRunsToDelete(runs, NOW, 0, idDaysAgo(2))).toEqual([]);
    expect(selectRunsToDelete(runs, NOW, 0)).toEqual([idDaysAgo(2)]);
  });
});
