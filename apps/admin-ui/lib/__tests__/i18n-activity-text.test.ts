import { join } from 'node:path';
import { createElement as h } from 'react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { installTinyDom, mount, textOf } from './support/tiny-dom';
import projectLogs from '../../messages/en/projectLogs.json';
import serverErrorsEn from '../../messages/en/serverErrors.json';
import serverTextsEn from '../../messages/en/serverTexts.json';
import germanTexts from '../../messages/de/serverTexts.json';
import type { ProjectActivityItem } from '@/lib/types';

installTinyDom();
const { ProjectActivityTimeline } = await import('@/components/project-activity-timeline');

type Line = [code: string, text: string, details?: Line[] | string];

/** Said in better English than the stored line. The dashboard shows the stored one in English; these go to the translators. */
const REWORDED = [
  'ACTIVITY_ROW_CHANGED', 'ACTIVITY_ROW_KEY', 'ACTIVITY_TABLE_RENAMED', 'ACTIVITY_BUCKET_MAX_FILE', 'ACTIVITY_BUCKET_RULE',
  'ACTIVITY_RULE_MODE', 'ACTIVITY_RULE_MODE_PREFIX', 'ACTIVITY_DOMAIN_STATUS', 'ACTIVITY_DATA_IMPORT_PLAN', 'ACTIVITY_ROWS_IMPORTED_UPDATED',
  'ACTIVITY_MIGRATED_DOCUMENTS', 'ACTIVITY_IMPORT_STALLED', 'ACTIVITY_IMPORT_OVERRAN', 'ACTIVITY_FUNCTION_DEPLOY_FAILED', 'JOB_DUMP_FAILED', 'JOB_PROJECT_NOT_FOUND',
  'ACTIVITY_SECRET_DATABASE_PASSWORD', 'ACTIVITY_SECRET_READONLY_PASSWORD', 'ACTIVITY_SECRET_ROLE_PASSWORDS', 'ACTIVITY_SECRET_SERVICE_KEY',
  'BRANCH_COPY_NOTES', 'EXTENSIONS_NEED_ADMIN', 'ACTIVITY_IDLE_WARNING_DETAIL', 'RECOVERY_UNAVAILABLE', 'RECOVERY_NO_BACKUP', 'ACTIVITY_RECOVERED_TO',
];

describe('the texts of the activity log', () => {
  it('say in the English catalog what the API stores', async () => {
    // Through a variable: the image that builds the dashboard has no platform-api beside it to type-check.
    const path = join(__dirname, '../../../platform-api/src/common/text-codes/activity-texts.ts');
    const { ACTIVITY_TEXTS } = (await import(path)) as { ACTIVITY_TEXTS: Line[] };
    const lines = ACTIVITY_TEXTS.flatMap(([code, text, details]) => [[code, text], ...(Array.isArray(details) ? details : [])] as Line[]);
    // A flow that failed on its address says what a refused request says (server-texts.ts reads both catalogs).
    const t = createTranslator({ locale: 'en', messages: { serverTexts: { ...serverErrorsEn, ...serverTextsEn } }, namespace: 'serverTexts' } as never) as unknown as (key: string, values: object) => string;

    const plain = (text: string) => text.replace(/\(s\)/g, 's').replace(/(\d)ms\b/g, '$1 ms').toLowerCase();
    const wrong = new Map<string, string>();
    const right = new Set<string>();
    for (const [code, text] of lines) {
      const values: Record<string, string | number> = {};
      const english = text.replace(/\{(\w+)(?:(#|%|@!|@)?|:([^{}]+))\}/g, (_, name: string, kind?: string, words?: string) => {
        const [id, said = id] = words ? words.split('|')[0].split('=') : [kind === '#' ? '5' : `<${name}>`];
        values[name] = kind === '#' ? 5 : id;
        return said;
      });
      const shown = t(code, values);
      if (plain(shown) === plain(english)) right.add(code);
      else wrong.set(code, `${english} | ${shown}`);
    }
    // A code with the wordings of two versions follows one of them.
    const differ = [...wrong].filter(([code]) => !right.has(code));
    expect(differ.filter(([code]) => !REWORDED.includes(code))).toEqual([]);
    expect(REWORDED.filter((code) => !differ.some(([c]) => c === code))).toEqual([]);
  });

  const row = (over: Partial<ProjectActivityItem>): ProjectActivityItem => ({
    id: over.title!, kind: 'sql.executed', title: '', detail: null, metadata: null, createdAt: '2026-12-01T10:00:00.000Z', userId: 'u1', actorName: 'Ada', ...over,
  });
  const items = [
    row({ title: 'SQL executed (1204 rows, 4ms)', detail: 'select 1', titleCode: { code: 'ACTIVITY_SQL_RAN_ROWS', params: { rows: 1204, ms: 4 } } }),
    row({
      kind: 'project_export.started', title: 'Project export started', detail: 'Including: database, auth, storage, config',
      titleCode: { code: 'ACTIVITY_EXPORT_STARTED' },
      detailCode: {
        code: 'ACTIVITY_INCLUDING', params: { parts: 'database, auth, storage, config' },
        nested: { parts: {
          code: 'ACTIVITY_LIST', params: { first: 'database', rest: 'auth, storage, config' },
          nested: { first: { code: 'ACTIVITY_PART_DATABASE' }, rest: {
            code: 'ACTIVITY_LIST', params: { first: 'auth', rest: 'storage, config' },
            nested: { first: { code: 'ACTIVITY_PART_AUTH' }, rest: {
              code: 'ACTIVITY_LIST', params: { first: 'storage', rest: 'config' },
              nested: { first: { code: 'ACTIVITY_PART_STORAGE' }, rest: { code: 'ACTIVITY_PART_CONFIG' } },
            } },
          } },
        } },
      },
    }),
    row({ kind: 'flow.created', title: 'A sentence of a later version', userId: null, actorName: 'System' }),
  ];
  const at = async (locale: string) =>
    (await mount(h(NextIntlClientProvider, { locale, messages: { projectLogs: { ...projectLogs, timeline: { ...projectLogs.timeline, system: 'Dienst' } } }, timeZone: 'UTC' } as never, h(ProjectActivityTimeline, { items })))).container;

  it('are the stored ones in English', async () => {
    const text = textOf(await at('en'));
    for (const { title, detail } of items) expect(text).toContain(title + (detail ?? ''));
  });

  it('follow the language, and leave SQL and unknown sentences as they are', async () => {
    const page = await at('de');
    const { ACTIVITY_EXPORT_STARTED: started, ACTIVITY_PART_CONFIG: config } = germanTexts as Record<string, string>;
    await expect.poll(() => textOf(page)).toContain(started);
    const text = textOf(page);
    expect(text).toContain('1.204');
    expect(text).not.toContain('SQL executed');
    expect(text).toContain(config);
    expect(text).not.toContain('Including');
    expect(text).toContain('select 1');
    expect(text).toContain('A sentence of a later version');
    // The API calls itself "System"; the page has its own word, and one for the kind of the row.
    expect(text).toContain('Dienst');
    expect(text).not.toContain('System');
    expect(text).toContain(projectLogs.kind.flow);
  });
});
