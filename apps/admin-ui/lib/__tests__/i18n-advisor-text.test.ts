import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import advisorRules from '../../messages/en/advisorRules.json';
import advisors from '../../messages/en/advisors.json';
import type { AdvisorFinding } from '@/lib/advisors';
import { formatDateTime } from '@/lib/format';
import { localizeFinding, skippedChecks } from '@/lib/i18n/advisor-text';
import { messageFallback } from '@/lib/i18n/config';
import type { Translator } from '@/lib/i18n/translator';

type Row = Record<string, unknown>;
interface Rules {
  ADVISOR_RULES: { id: string; map(rows: Row[]): AdvisorFinding[] }[];
  privateBucketFindings(buckets: { name: string; public: boolean }[], rules: { bucket: string }[]): AdvisorFinding[];
  authPolicyFindings(policies: { bruteForceProtected: boolean }): AdvisorFinding[];
}

const onError = vi.fn();
const translator = <T extends 'advisorRules' | 'advisors'>(namespace: T, messages: object, locale = 'en') =>
  createTranslator({ locale, messages: { [namespace]: messages }, namespace, onError, getMessageFallback: messageFallback } as never) as unknown as Translator<T>;
const t = translator('advisorRules', advisorRules);

/** Rows that bring out every variant of every rule. */
const READERS = [['anon', 'authenticated'], ['anon'], ['authenticated'], []];
const at = { schema: 'public', table: 'todos', view: 'v', name: 'f', args: 'a integer' };
const ROWS: Record<string, Row[]> = {
  rls_disabled: READERS.flatMap((writers) => [0, 1, 3].map((policies) => ({ ...at, writers, policies }))),
  rls_enabled_no_policy: [at],
  unindexed_foreign_key: [{ ...at, constraint: 'fk', columns: ['a', 'b'] }],
  security_definer_search_path: [at],
  unused_index: [{ ...at, index: 'i', index_bytes: 9_000_000, stats_since: new Date('2026-12-01T10:00:00Z') }],
  no_primary_key: [{ ...at, has_id: true }, { ...at, has_id: false }],
  security_definer_view: READERS.flatMap((readers) => [['public.a'], ['public.a', 'public.b']].map((rls_tables) => ({ ...at, readers, rls_tables }))),
  security_definer_view_chain: READERS.flatMap((readers) => [['public.a'], ['public.a', 'public.b']].map((definer_views) => ({ ...at, readers, definer_views }))),
  extension_relation_exposed: READERS.flatMap((readers) => [true, false].map((owned) => ({ ...at, extension: 'pg_x', readers, owned }))),
  security_definer_exposed: READERS.slice(0, 3).map((callers) => ({ ...at, callers })),
  materialized_view_exposed: READERS.slice(0, 3).flatMap((readers) => [['public.a'], ['public.a', 'public.b']].map((rls_tables) => ({ ...at, readers, rls_tables }))),
  duplicate_index: [{ ...at, index: 'i', keep: 'i_key', index_bytes: 9_000_000 }],
};

let api: Rules;
let findings: AdvisorFinding[];
beforeAll(async () => {
  // Through a variable: the image that builds the dashboard has no platform-api beside it to type-check.
  const path = join(__dirname, '../../../platform-api/src/modules/advisors/advisor-rules.ts');
  api = await import(/* @vite-ignore */ path);
  findings = [
    ...api.ADVISOR_RULES.flatMap((rule) => rule.map(ROWS[rule.id] ?? [])),
    ...api.privateBucketFindings([{ name: 'files', public: false }], []),
    ...api.authPolicyFindings({ bruteForceProtected: false }),
  ];
});

/** The two sides write a size and a date differently; everything else is compared to the letter. */
const plain = (text: string) =>
  text.replace(/\d+(\.\d+)? (B|kB|KB|MB|GB)\b/g, 'SIZE').replace(formatDateTime('2026-12-01T10:00:00.000Z'), 'DATE').replace('2026-12-01T10:00:00.000Z', 'DATE');

describe('localizeFinding', () => {
  it('has a text for every rule of the API, and no rule without one', () => {
    expect(new Set(findings.map((f) => f.ruleId))).toEqual(new Set(Object.keys(advisorRules)));
    expect(api.ADVISOR_RULES.map((r) => r.id).filter((id) => !ROWS[id]?.length)).toEqual([]);
  });

  it('says in English what the API says, in every variant of every rule', () => {
    for (const f of findings) {
      const shown = localizeFinding(f, t);
      for (const part of ['title', 'detail', 'docsHint', 'fixSql'] as const) {
        expect(plain(shown[part]), `${f.ruleId}.${part}`).toBe(plain(f[part]));
      }
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it('takes the text from the catalog of the language, with sizes and dates of that language', () => {
    const de = translator('advisorRules', {
      ...advisorRules,
      unused_index: { title: 'Ungenutzter Index', detail: '{entity}: {indexBytes}, {since}', hint: 'Hinweis' },
      auth_brute_force_disabled: { ...advisorRules.auth_brute_force_disabled, fix: 'Kein SQL.\nZeile zwei.' },
    }, 'de');
    const [index] = findings.filter((f) => f.ruleId === 'unused_index').map((f) => localizeFinding(f, de));
    expect(index).toMatchObject({ title: 'Ungenutzter Index', docsHint: 'Hinweis', fixSql: 'DROP INDEX IF EXISTS public.i;' });
    expect(index.detail).toBe(`public.i: 8.58 MB, ${formatDateTime('2026-12-01T10:00:00.000Z')}`);
    const [auth] = findings.filter((f) => f.ruleId === 'auth_brute_force_disabled').map((f) => localizeFinding(f, de));
    expect(auth.fixSql).toBe('-- Kein SQL.\n-- Zeile zwei.');
  });

  it('keeps the text of the API for an unknown rule, an older API and a missing param', () => {
    const [known] = findings;
    const other = { ...known, ruleId: 'brand_new' };
    expect(localizeFinding(other, t)).toEqual(other);
    expect(localizeFinding({ ...known, params: undefined }, t)).toEqual({ ...known, params: undefined });
    const index = { ...findings.find((f) => f.ruleId === 'unused_index')!, params: { table: 'todos', indexBytes: 1 } };
    expect(localizeFinding(index, t).detail).toBe(index.detail);
  });
});

describe('skippedChecks', () => {
  it('names the check and why it did not run', () => {
    const tAdvisors = translator('advisors', advisors);
    expect(
      skippedChecks(
        [
          { ruleId: 'rls_disabled', reason: 'timed out', code: 'TIMED_OUT' },
          { ruleId: 'unused_index', reason: 'permission denied', code: 'FAILED' },
          { ruleId: 'brand_new', reason: 'timed out' },
        ],
        tAdvisors,
        t,
      ),
    ).toBe('Row-level security is off (timed out), Unused index (permission denied), brand_new (timed out)');
  });
});
