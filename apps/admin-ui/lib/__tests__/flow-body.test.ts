import { describe, expect, it } from 'vitest';
import { bodyProblem, bodyText, withParsedBody } from '../flow-body';
import { headerNameProblem } from '../flow-headers';
import type { FlowAction } from '../types';

const http = (body?: unknown): FlowAction => ({ type: 'http.request', url: 'https://example.com', body });

describe('flow request body', () => {
  it('shows a stored object as formatted JSON and a string as it is', () => {
    expect(bodyText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(bodyText('a=1')).toBe('a=1');
    expect(bodyText(undefined)).toBe('');
  });

  it('flags broken JSON but not plain text or a placeholder', () => {
    expect(bodyProblem('{"a":')).toBe('The body is not valid JSON.');
    expect(bodyProblem('{{input.payload}}')).toBeNull();
    expect(bodyProblem('hello')).toBeNull();
    expect(bodyProblem('[1, 2]')).toBeNull();
  });

  it('saves typed JSON as JSON and keeps an unchanged stored text body', () => {
    expect(withParsedBody(http('{"a":"{{input.a}}"}'), []).body).toEqual({ a: '{{input.a}}' });
    expect(withParsedBody(http('42'), []).body).toBe('42');
    expect(withParsedBody(http('{"a":1}'), [http('{"a":1}')]).body).toBe('{"a":1}');
  });
});

describe('new header name', () => {
  it('refuses a malformed or repeated name', () => {
    const action: FlowAction = { type: 'http.request', url: 'u', headers: { Accept: 'x' } };
    expect(headerNameProblem(action, 'X-Trace')).toBeNull();
    expect(headerNameProblem(action, 'accept')).toBe('This header is already listed.');
    expect(headerNameProblem(action, 'Bad Name')).toBe('A header name has no spaces or colons.');
  });
});
