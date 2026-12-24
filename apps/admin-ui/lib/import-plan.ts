import type { Translator } from '@/lib/i18n/translator';
import type { DataImportColumnType, DataImportInferredColumn } from '@/lib/types';

/** Names and checks of the Import Data wizard's plan. */

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface MappingRow {
  source: string;
  target: string;
  type: DataImportColumnType;
  nullable: boolean;
  /** When false, the user has chosen to drop this column from the import. */
  include: boolean;
}

export interface ExistingColumn {
  name: string;
  type: string;
  nullable: boolean;
  isPrimary: boolean;
  defaultValue: string | null;
}

/**
 * Letters with diacritics folded to ASCII (Turkish s-cedilla → "s", dotless
 * i → "i"), matching the server. Escapes keep the source ASCII-only.
 */
const TRANSLITERATION: Record<string, string> = {
  '\u015f': 's', '\u015e': 'S', '\u00e7': 'c', '\u00c7': 'C', '\u011f': 'g', '\u011e': 'G',
  '\u0131': 'i', '\u0130': 'I', '\u00f6': 'o', '\u00d6': 'O', '\u00fc': 'u', '\u00dc': 'U',
  '\u00df': 'ss',
};

function transliterate(s: string): string {
  return s
    .replace(/[\u015f\u015e\u00e7\u00c7\u011f\u011e\u0131\u0130\u00f6\u00d6\u00fc\u00dc\u00df]/g, (ch) => TRANSLITERATION[ch] ?? ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Light normalization while typing: keeps a trailing "_" so it can be typed. */
export function sanitizeWhileTyping(s: string): string {
  return transliterate(s).toLowerCase().replace(/[^a-z0-9_]+/g, '_');
}

/** Full normalization (on blur and before starting): no leading/trailing "_". */
export function sanitize(s: string): string {
  return transliterate(s)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, '_$1');
}

/**
 * The column a row is written to. Only a column the import creates gets a plain name; one that is
 * already in the table is named as the table names it ("createdAt", "Prénom Usuel").
 */
export function targetName(target: string, mode: 'existing' | 'new'): string {
  return mode === 'new' ? sanitize(target) : target.trim();
}

/** Lookup of existing columns by exact, lower-case, underscore-free and plain name. */
export function buildColumnLookup(cols: ExistingColumn[]): Map<string, ExistingColumn> {
  const map = new Map<string, ExistingColumn>();
  for (const c of cols) {
    for (const key of [c.name, c.name.toLowerCase(), c.name.toLowerCase().replace(/_/g, '')]) {
      if (!map.has(key)) map.set(key, c);
    }
  }
  // Last, so that a column never takes the place of one with exactly that name.
  for (const c of cols) {
    const plain = sanitize(c.name);
    if (plain && !map.has(plain)) map.set(plain, c);
  }
  return map;
}

export function matchColumn(
  lookup: Map<string, ExistingColumn>,
  c: DataImportInferredColumn,
): ExistingColumn | null {
  const original = c.originalName.trim();
  const candidates = [
    original,
    original.toLowerCase(),
    c.name,
    c.name.toLowerCase(),
    c.name.replace(/_/g, ''),
  ];
  for (const key of candidates) {
    const hit = lookup.get(key);
    if (hit) return hit;
  }
  return null;
}

/** The same checks the server runs, so problems show up before Start. */
export function validatePlan(
  input: {
    targetMode: 'existing' | 'new';
    tableName: string;
    mappings: MappingRow[];
    existingColumns: ExistingColumn[] | null;
    conflictMode: 'skip' | 'update' | 'fail';
    conflictColumns: string[];
  },
  t: Translator<'importData.plan'>,
): string[] {
  const errors: string[] = [];
  if (input.targetMode === 'existing' && !input.tableName) {
    errors.push(t('pickTable'));
  }
  if (input.targetMode === 'new' && !input.tableName) {
    errors.push(t('chooseName'));
  } else if (input.targetMode === 'new' && !IDENT_RE.test(input.tableName)) {
    errors.push(t('badTableName', { name: input.tableName }));
  }

  const included = input.mappings.filter((m) => m.include);
  if (included.length === 0) errors.push(t('includeColumn'));

  const seen = new Map<string, string>();
  for (const m of included) {
    const target = targetName(m.target, input.targetMode);
    if (!target) {
      errors.push(t('chooseTarget', { source: m.source }));
      continue;
    }
    if (input.targetMode === 'new' && !IDENT_RE.test(target)) {
      errors.push(t('badColumnName', { target, source: m.source }));
      continue;
    }
    if (input.existingColumns && !input.existingColumns.some((c) => c.name === target)) {
      errors.push(t('unknownColumn', { target, source: m.source }));
    }
    const prev = seen.get(target);
    if (prev !== undefined) {
      errors.push(t('duplicateTarget', { first: prev, second: m.source, target }));
    }
    seen.set(target, m.source);
  }

  if (input.conflictMode !== 'fail') {
    if (input.conflictColumns.length === 0) {
      errors.push(t('noConflictColumns'));
    } else {
      const missing = input.conflictColumns.filter((c) => !seen.has(c));
      if (missing.length > 0) {
        errors.push(t('conflictNotImported', { columns: missing.join(', '), count: missing.length }));
      }
    }
  }
  return errors;
}
