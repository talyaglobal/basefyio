import type { AdvisorFinding, AdvisorReport } from '@/lib/advisors';
import type { Translator } from '@/lib/i18n/translator';
import { serverValues, type ServerParams } from '@/lib/i18n/server-values';

type LooseTranslator = ((key: string, values: ServerParams) => string) & { has(key: string): boolean };

/** Every line is a comment: the fix is an instruction, not a statement to run. */
const isCommentOnly = (sql: string) => sql.split('\n').every((line) => line.startsWith('--'));

/**
 * A finding with its texts from the `advisorRules` catalog (by `ruleId` and `params`). Statements, names and
 * everything the panel decides on stay as the API sent them. A rule without a text here, a param that is missing
 * and an API that sends no `params` yet all leave the English text of the API.
 */
export function localizeFinding(finding: AdvisorFinding, t: Translator<'advisorRules'>): AdvisorFinding {
  const { ruleId, params } = finding;
  if (!params || !/^\w+$/.test(ruleId)) return finding;
  // The key is only known at run time, so its arguments cannot be typed.
  const loose = t as unknown as LooseTranslator;
  const values = serverValues({ entity: finding.entity, ...params });
  const text = (part: 'title' | 'detail' | 'hint' | 'fix', english: string) => {
    const key = `${ruleId}.${part}`;
    if (!english || !loose.has(key)) return english;
    const shown = loose(key, values);
    // A message that cannot be written answers with its key.
    return shown && shown !== `advisorRules.${key}` ? shown : english;
  };
  const fix = isCommentOnly(finding.fixSql) ? text('fix', finding.fixSql) : finding.fixSql;
  return {
    ...finding,
    title: text('title', finding.title),
    detail: text('detail', finding.detail),
    docsHint: text('hint', finding.docsHint),
    fixSql:
      fix === finding.fixSql
        ? fix
        : fix
            .split('\n')
            .map((line) => `-- ${line}`)
            .join('\n'),
  };
}

/** The checks that did not run, by the name they have on the screen instead of their id. */
export function skippedChecks(
  skipped: AdvisorReport['skippedRules'],
  t: Translator<'advisors'>,
  tRules: Translator<'advisorRules'>,
): string {
  const loose = tRules as unknown as LooseTranslator;
  return skipped
    .map(({ ruleId, reason, code }) => {
      const key = `${ruleId}.title`;
      const check = /^\w+$/.test(ruleId) && loose.has(key) ? loose(key, { writers: 'none' }) : ruleId;
      return code ? t('skippedCheck', { check, code, reason }) : `${check} (${reason})`;
    })
    .join(', ');
}
