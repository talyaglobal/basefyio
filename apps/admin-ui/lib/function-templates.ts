/**
 * Templates for a new function. They are the templates of the acceptance suite
 * (tests/functions-acceptance/templates), copied here by `node tests/functions-acceptance/templates.mjs --write`:
 * the code a person starts from is the code the suite deploys and calls. Every template has `index.ts` at its root.
 */
import { GENERATED_FUNCTION_TEMPLATES } from './function-templates.generated';
import type { FunctionAuthMode } from './functions';
import type { Translator } from './i18n/translator';

export interface FunctionTemplateFile {
  path: string;
  content: string;
}

export interface FunctionTemplate {
  id: string;
  title: string;
  description: string;
  /** Who should be able to call it; the new function is created with this access. */
  authMode: FunctionAuthMode;
  secrets: Array<{ name: string; help: string; optional: boolean }>;
  files: FunctionTemplateFile[];
}

export const FUNCTION_TEMPLATES: FunctionTemplate[] = GENERATED_FUNCTION_TEMPLATES.map((t) => ({ ...t, files: t.files.map((f) => ({ ...f })) }));

export function getTemplate(id: string): FunctionTemplate {
  return FUNCTION_TEMPLATES.find((t) => t.id === id) ?? FUNCTION_TEMPLATES[0];
}

/** The secrets a template needs, as one line for the picker; null when it needs none. */
export function templateSecretsHint(t: FunctionTemplate, text: Translator<'functions.templatePicker'>): string | null {
  const required = t.secrets.filter((s) => !s.optional).map((s) => s.name);
  const optional = t.secrets.filter((s) => s.optional).map((s) => s.name);
  if (!required.length && !optional.length) return null;
  const values = { count: required.length, names: required.join(', '), optional: optional.join(', ') };
  if (!required.length) return text('optionalSecrets', values);
  return text(optional.length ? 'needsAndOptionalSecrets' : 'needsSecrets', values);
}
