import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import functions from '../../messages/en/functions.json';
import { FUNCTION_TEMPLATES, getTemplate, templateSecretsHint } from '../function-templates';
import { filePathProblem, hasEntrypoint } from '../function-files';

const picker = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.templatePicker' });
const filePath = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.code.path' });
const ROOT = join(__dirname, '..', '..', '..', '..', 'tests', 'functions-acceptance', 'templates');

describe('function templates', () => {
  it('has unique ids and non-empty text', () => {
    const ids = FUNCTION_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(9);
    for (const t of FUNCTION_TEMPLATES) {
      expect(t.title).toBeTruthy();
      expect(t.description).toBeTruthy();
      expect(['key', 'user', 'public']).toContain(t.authMode);
    }
  });

  it('every template has an entrypoint at the root and valid, unique paths', () => {
    for (const t of FUNCTION_TEMPLATES) {
      const paths = t.files.map((f) => f.path);
      expect(hasEntrypoint(paths), t.id).toBe(true);
      expect(new Set(paths).size).toBe(paths.length);
      paths.forEach((p, i) => expect(filePathProblem(p, paths.filter((_, j) => j !== i), filePath), `${t.id}:${p}`).toBeNull());
      for (const f of t.files) expect(f.content.trim().length).toBeGreaterThan(0);
    }
  });

  it('is the code the acceptance suite deploys, byte for byte (run templates.mjs --write after a change)', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'templates.json'), 'utf8'));
    expect(FUNCTION_TEMPLATES.map((t) => t.id)).toEqual(manifest.templates.map((t: { id: string }) => t.id));
    for (const t of FUNCTION_TEMPLATES) expect(t.files[0].content, t.id).toBe(readFileSync(join(ROOT, t.id, 'index.ts'), 'utf8'));
  });

  it('has the title and description of every template in the English catalog, as generated', () => {
    const generated = Object.fromEntries(FUNCTION_TEMPLATES.map((t) => [t.id, { title: t.title, description: t.description }]));
    expect(functions.templates).toEqual(generated);
  });

  it('webhook checks the raw body, falls back to the first template, names its secrets', () => {
    expect(getTemplate('payment-webhook').files[0].content).toContain('await req.text()');
    expect(getTemplate('payment-webhook').authMode).toBe('public');
    expect(getTemplate('nope').id).toBe('hello');
    expect(templateSecretsHint(getTemplate('hello'), picker)).toBeNull();
    expect(templateSecretsHint(getTemplate('send-mail'), picker)).toBe('Needs the secrets MAIL_API_URL, MAIL_API_KEY, MAIL_FROM. Add them in the Secrets tab.');
    expect(templateSecretsHint(getTemplate('payment-webhook'), picker)).toBe('Needs the secret WEBHOOK_SIGNING_SECRET; optional: WEBHOOK_SIGNATURE_HEADER. Add them in the Secrets tab.');
  });
});
