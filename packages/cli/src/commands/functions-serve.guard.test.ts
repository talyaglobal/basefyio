import { describe, expect, it } from 'vitest';
import { isLocalHost, isLocalRequest } from './functions-serve.js';

describe('functions serve request guard', () => {
  it('answers only local hosts', () => {
    expect(isLocalHost('localhost:54321') && isLocalHost('127.0.0.1:1') && isLocalHost('[::1]:9')).toBe(true);
    expect(isLocalHost('evil.example:80')).toBe(false);
    expect(isLocalHost('127.0.0.1.evil.example')).toBe(false);
    expect(isLocalHost(undefined)).toBe(false);
  });
  it('refuses requests from other web pages', () => {
    expect(isLocalRequest(undefined, undefined)).toBe(true);
    expect(isLocalRequest('http://localhost:3000', 'same-site')).toBe(true);
    expect(isLocalRequest('https://evil.example', undefined)).toBe(false);
    expect(isLocalRequest(undefined, 'cross-site')).toBe(false);
    expect(isLocalRequest('null', undefined)).toBe(false);
  });
});
