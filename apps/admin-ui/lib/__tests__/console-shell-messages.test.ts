import { describe, expect, it } from 'vitest';
import consoleShell from '../../messages/en/consoleShell.json';
import { CONSOLE_TITLES } from '../console-titles';

describe('console sidebar', () => {
  it('names each route as its tab title does, in English', () => {
    const { groups: _groups, ...items } = consoleShell.nav;
    expect(Object.values(items)).toEqual(Object.values(CONSOLE_TITLES));
  });
});
