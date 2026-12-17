import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PackError, checkTimezoneArg, formatStats, parseLevelArg, parseRetriesArg, parseSinceArg } from './functions.js';
import { GENERATED_FUNCTION_TEMPLATES } from './function-templates.generated.js';

describe('functions logs / schedule / stats arguments', () => {
  it('--level takes a comma list of known levels', () => {
    expect(parseLevelArg('WARN, error,warn')).toBe('warn,error');
    expect(() => parseLevelArg('fatal')).toThrow(PackError);
    expect(() => parseLevelArg(',')).toThrow(PackError);
  });

  it('--since takes an ISO time or a duration back from now', () => {
    const now = Date.parse('2026-12-17T10:00:00Z');
    expect(parseSinceArg('15m', now)).toBe('2026-12-17T09:45:00.000Z');
    expect(parseSinceArg('2h', now)).toBe('2026-12-17T08:00:00.000Z');
    expect(parseSinceArg('1d', now)).toBe('2026-12-16T10:00:00.000Z');
    expect(parseSinceArg('30s', now)).toBe('2026-12-17T09:59:30.000Z');
    expect(parseSinceArg('2026-12-17T08:00:00Z', now)).toBe('2026-12-17T08:00:00.000Z');
    expect(() => parseSinceArg('yesterday', now)).toThrow(PackError);
  });

  it('--timezone and --retries', () => {
    expect(checkTimezoneArg(' Europe/Istanbul ')).toBe('Europe/Istanbul');
    expect(checkTimezoneArg('UTC')).toBe('UTC');
    expect(() => checkTimezoneArg('Mars/Base')).toThrow(PackError);
    expect(parseRetriesArg('0')).toBe(0);
    expect(parseRetriesArg('3')).toBe(3);
    for (const bad of ['4', '-1', '1.5', 'two', '']) expect(() => parseRetriesArg(bad)).toThrow(PackError);
  });

  it('stats lines', () => {
    const lines = formatStats({ range: '24h', totals: { calls: 200, errors: 9, serverErrors: 3, rejected: 2, coldStarts: 4, p50Ms: 12, p95Ms: 340, avgCpuMs: null } });
    expect(Object.fromEntries(lines)).toMatchObject({ Calls: '200', Errors: '9 (4.5%)', 'Server errors': '3 (1.5%)', 'Duration p95': '340 ms', 'CPU per call (avg)': '-' });
    expect(Object.fromEntries(formatStats({ range: '1h', totals: { calls: 0, errors: 0, serverErrors: 0, rejected: 0, coldStarts: 0, p50Ms: null, p95Ms: null, avgCpuMs: null } })).Errors).toBe('0 (-)');
  });
});

describe('templates for  functions new --template', () => {
  it('are the acceptance suite templates, byte for byte', () => {
    const root = join(__dirname, '..', '..', '..', '..', 'tests', 'functions-acceptance', 'templates');
    const manifest = JSON.parse(readFileSync(join(root, 'templates.json'), 'utf8'));
    expect(GENERATED_FUNCTION_TEMPLATES.map((t) => t.id)).toEqual(manifest.templates.map((t: { id: string }) => t.id));
    for (const t of GENERATED_FUNCTION_TEMPLATES) {
      expect(t.files[0].content).toBe(readFileSync(join(root, t.id, 'index.ts'), 'utf8'));
    }
  });
});
