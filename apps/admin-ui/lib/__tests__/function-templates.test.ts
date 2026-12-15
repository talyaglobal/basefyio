import { describe, expect, it } from 'vitest';
import { FUNCTION_TEMPLATES, getTemplate } from '../function-templates';
import { filePathProblem, hasEntrypoint } from '../function-files';

describe('function templates', () => {
  it('has unique ids and non-empty text', () => {
    const ids = FUNCTION_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of FUNCTION_TEMPLATES) {
      expect(t.title).toBeTruthy();
      expect(t.description).toBeTruthy();
    }
  });

  it('every template has an entrypoint at the root and valid, unique paths', () => {
    for (const t of FUNCTION_TEMPLATES) {
      const paths = t.files.map((f) => f.path);
      expect(hasEntrypoint(paths), t.id).toBe(true);
      expect(new Set(paths).size).toBe(paths.length);
      paths.forEach((p, i) => expect(filePathProblem(p, paths.filter((_, j) => j !== i)), `${t.id}:${p}`).toBeNull());
      for (const f of t.files) expect(f.content.trim().length).toBeGreaterThan(0);
    }
  });

  it('uses the injected variable names and falls back to the first template', () => {
    expect(getTemplate('db-query').files[0].content).toContain('BASEFYIO_SERVICE_ROLE_KEY');
    expect(getTemplate('webhook').files[0].content).toContain('await req.text()');
    expect(getTemplate('nope').id).toBe('hello');
  });
});
