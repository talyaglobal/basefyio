import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPreference, savePreference } from '@/lib/preferences';

const area = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('view preferences', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the local and the session area apart', () => {
    vi.stubGlobal('window', { localStorage: area(), sessionStorage: area() });
    savePreference('k', 'a');
    savePreference('k', 'b', 'session');
    expect(readPreference('k')).toBe('a');
    expect(readPreference('k', 'session')).toBe('b');
    expect(readPreference('other')).toBeNull();
  });

  it('does not break the page when the storage is full', () => {
    const full = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    vi.stubGlobal('window', { localStorage: full, sessionStorage: full });
    expect(() => savePreference('k', 'v')).not.toThrow();
  });

  it('does not break the page when the browser blocks storage altogether', () => {
    const blocked = {};
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(blocked, name, { get: () => { throw new DOMException('blocked', 'SecurityError'); } });
    }
    vi.stubGlobal('window', blocked);
    expect(readPreference('k')).toBeNull();
    expect(() => savePreference('k', 'v', 'session')).not.toThrow();
  });

  it.each([
    'components/dashboard-shell.tsx',
    'app/dashboard/projects/(list)/page.tsx',
    'components/project-shell.tsx',
    'app/dashboard/feedbacks/page.tsx',
    'components/context-help-panel.tsx',
    'components/ai-assistant.tsx',
    'components/ai-assistant-v2.tsx',
    'components/table-editor.tsx',
  ])('%s writes its preferences through the helper', (file) => {
    const source = readFileSync(`${process.cwd()}/${file}`, 'utf8');
    expect(source).toContain("from '@/lib/preferences'");
    expect(source).not.toMatch(/localStorage\.setItem/);
  });
});
