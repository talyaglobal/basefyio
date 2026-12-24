import type { Translator } from '@/lib/i18n/translator';

/** Root console Tests page: GET /admin/console/tests and /admin/console/tests/runs/:id. */
export type TestCaseStatus = 'planned' | 'running' | 'passed' | 'failed' | 'fixed' | 'blocked';

export interface TestCaseRow {
  id: string;
  sprint: string;
  area: string;
  title: string;
  expected: string;
  status: string;
  note: string;
  commitSha: string | null;
  updatedAt: string;
}

export interface TestSuiteSummary {
  id: string;
  title: string;
  kind: string;
  status: string;
  durationMs: number;
  passed: number;
  failed: number;
  skipped: number;
  flakyCount: number;
}

export interface TestRunRow {
  id: string;
  label: string;
  environment: string;
  status: string;
  version: string | null;
  commitSha: string | null;
  branch: string | null;
  passed: number;
  failed: number;
  skipped: number;
  startedAt: string;
  finishedAt: string;
  suites: TestSuiteSummary[];
}

type TestNote = { name: string; message: string };

export interface TestRunDetail extends Omit<TestRunRow, 'suites'> {
  suites: Array<Omit<TestSuiteSummary, 'flakyCount'> & { failures: TestNote[]; flaky: TestNote[] }>;
}

export interface TestLabOverview {
  runs: TestRunRow[];
  cases: TestCaseRow[];
}

const DONE = new Set(['passed', 'fixed']);

export interface SprintProgress {
  name: string;
  cases: TestCaseRow[];
  done: number;
  failed: number;
}

/** Cases grouped by sprint, in the order the API sent them. */
export function groupBySprint(cases: TestCaseRow[]): SprintProgress[] {
  const map = new Map<string, SprintProgress>();
  for (const c of cases) {
    const s = map.get(c.sprint) ?? { name: c.sprint, cases: [], done: 0, failed: 0 };
    s.cases.push(c);
    if (DONE.has(c.status)) s.done++;
    if (c.status === 'failed') s.failed++;
    map.set(c.sprint, s);
  }
  return [...map.values()];
}

export function formatDuration(ms: number, t: Translator<'consoleTests.duration'>): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? t('seconds', { seconds: String(s) }) : t('minutes', { minutes: String(Math.floor(s / 60)), seconds: String(s % 60) });
}
