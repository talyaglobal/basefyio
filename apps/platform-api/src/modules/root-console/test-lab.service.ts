import { readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../../common/errors/coded';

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
 * The root console's Tests page. The runs and planned checks recorded in test-lab-data/ travel with the release and
 * are stored at start-up; no route can add or change a result.
 */
@Injectable()
export class TestLabService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TestLabService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Never delays or fails the start: the page then shows what was stored before. */
  onApplicationBootstrap(): void {
    void this.storeRecorded().catch((err) => this.logger.warn(`Recorded test results not stored: ${err?.message ?? err}`));
  }

  async storeRecorded(dir = join(__dirname, 'test-lab-data')): Promise<void> {
    const read = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
    // A run never changes once recorded, so replicas starting together cannot store it twice.
    await this.prisma.testRun.createMany({ data: read('runs.json'), skipDuplicates: true });
    const cases: { id: string }[] = read('cases.json');
    await this.prisma.testCase.createMany({ data: cases as any, skipDuplicates: true });
    for (const { id, ...rest } of cases as any[]) {
      // Only a row that differs is written, so updatedAt keeps saying when a check last moved.
      await this.prisma.testCase.updateMany({
        where: { id, NOT: { status: rest.status, note: rest.note, title: rest.title, expected: rest.expected, sprint: rest.sprint, sortOrder: rest.sortOrder } },
        data: { ...rest, updatedAt: new Date() },
      });
    }
  }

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
    if (!row) throw new NotFoundException(coded('TEST_RUN_NOT_FOUND', 'No such test run'));
    return { ...row, suites: readSuites(row.suites) };
  }
}
