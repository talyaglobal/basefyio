import { describe, expect, it } from 'vitest';
import { buildTestUrl, classifyTestResponse, formatBody, headersFromRows } from '../function-test';

describe('test call helpers', () => {
  it('builds the gateway url', () => {
    expect(buildTestUrl('https://x.io/', 'hello', '', '')).toBe('https://x.io/api/functions/v1/hello');
    expect(buildTestUrl('https://x.io/api', 'hello', '/a b/c', '?q=1')).toBe('https://x.io/api/functions/v1/hello/a%20b/c?q=1');
  });
  it('a keyless call names its project in the path (#572)', () => {
    expect(buildTestUrl('https://x.io/api', 'hello', '/a', '?q=1', 'proj-1')).toBe('https://x.io/api/p/proj-1/functions/v1/hello/a?q=1');
    expect(buildTestUrl('https://x.io', 'hello', '', '', undefined)).toBe('https://x.io/api/functions/v1/hello');
  });
  it('drops empty and apikey header rows', () => {
    expect(headersFromRows([{ key: ' ', value: 'x' }, { key: 'ApiKey', value: 'z' }, { key: 'X-A', value: '1' }])).toEqual({ 'X-A': '1' });
  });
  it('tells relay errors from function errors', () => {
    expect(classifyTestResponse(502, new Headers({ 'x-bf-relay-error': 'true' }))).toBe('relay-error');
    expect(classifyTestResponse(500, new Headers())).toBe('function-error');
    expect(classifyTestResponse(204, new Headers())).toBe('ok');
  });
  it('pretty prints JSON only', () => {
    expect(formatBody('{"a":1}', 'application/json')).toBe('{\n  "a": 1\n}');
    expect(formatBody('plain', 'text/plain')).toBe('plain');
    expect(formatBody('{oops', 'application/json')).toBe('{oops');
  });
});
