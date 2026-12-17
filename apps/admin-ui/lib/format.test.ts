import { describe, expect, it } from 'vitest';
import { humanizeMessage } from './format';

const A = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';
const B = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

describe('humanizeMessage', () => {
  it('returns an empty string for nothing', () => {
    expect(humanizeMessage(null)).toBe('');
    expect(humanizeMessage(undefined)).toBe('');
    expect(humanizeMessage('')).toBe('');
  });

  it('hides a bare "(uuid)" and the id after "word:", and turns codes into words', () => {
    expect(humanizeMessage(`AUTH_USER_DEACTIVATED user (${A}) on team:${B}`)).toBe('auth user deactivated user on team');
    expect(humanizeMessage(`ROLE_CHANGED (${A}) on team: ${B}`)).toBe('role changed on team');
  });

  it('keeps a stored backup-failure message readable: no stripped ids, no broken parentheses', () => {
    const out = humanizeMessage(`Project ${A}: 2 psql error(s) (verification ${B})`);
    expect(out).toBe(`Project ${A}: 2 psql error(s) (verification ${B})`);
    expect(out).not.toMatch(/Project\s*:/);
    expect(out).not.toContain('(verification )');
  });

  it('keeps the project name and id of the new backup-failure message', () => {
    const msg = `Project "Shop" (id ${A}): 2 psql error(s) (verification ${B})`;
    expect(humanizeMessage(msg)).toBe(msg);
  });

  it('does not touch ordinary text, plain parentheses or the letter s', () => {
    expect(humanizeMessage('Disk is 91% full (threshold 90%) on host-1')).toBe('Disk is 91% full (threshold 90%) on host-1');
    expect(humanizeMessage('users: 3 sessions')).toBe('users: 3 sessions');
  });

  it('only a full uuid is hidden, not shorter hex in parentheses', () => {
    expect(humanizeMessage('Restored (abc123) ok')).toBe('Restored (abc123) ok');
  });
});
