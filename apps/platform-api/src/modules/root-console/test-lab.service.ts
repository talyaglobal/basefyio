import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface TestSuiteResult {
  id: string;
  title: string;
  kind: string;
  status: string;
  durationMs: number;
  passed: number;
  failed: number;
  skipped: number;
  failures: { name: string; message: string }[];
  /** Tests that failed once and passed when run again on their own. */
  flaky: { name: string; message: string }[];
}

export type TestSuiteSummary = Omit<TestSuiteResult, 'failures' | 'flaky'> & { flakyCount: number };

const RUNS_SHOWN = 50;

/** The stored JSON as the page expects it, whatever an older sync script wrote. */
export function readSuites(value: unknown): TestSuiteResult[] {
  if (!Array.isArray(value)) return [];
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const notes = (v: unknown) =>
    (Array.isArray(v) ? v : []).map((f) => ({ name: text(f?.name), message: text(f?.message) }));
  return value
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      id: text(s.id),
      title: text(s.title) || text(s.id),
      kind: text(s.kind) || 'other',
      status: s.status === 'passed' ? 'passed' : 'failed',
      durationMs: num(s.durationMs),
      passed: num(s.passed),
      failed: num(s.failed),
      skipped: num(s.skipped),
      failures: notes(s.failures),
      flaky: notes(s.flaky),
    }));
}

/**
 * The root console's Tests page. Like the technical docs, the rows are written by the operator's sync script straight
 * into test_runs and test_cases and only read here: no route can add or change a result.
 */
@Injectable()
export class TestLabService {
  constructor(private readonly prisma: PrismaService) {}

  async overview() {
    const [runs, cases] = await Promise.all([
      this.prisma.testRun.findMany({ orderBy: { startedAt: 'desc' }, take: RUNS_SHOWN }),
      this.prisma.testCase.findMany({ orderBy: [{ sprint: 'asc' }, { sortOrder: 'asc' }] }),
    ]);
    return {
      runs: runs.map(({ suites, ...run }) => ({
        ...run,
        suites: readSuites(suites).map(({ failures: _f, flaky, ...s }): TestSuiteSummary => ({ ...s, flakyCount: flaky.length })),
      })),
      cases,
    };
  }

  async run(id: string) {
    const row = await this.prisma.testRun.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('No such test run');
    return { ...row, suites: readSuites(row.suites) };
  }
}
