import { describe, expect, it } from 'vitest';
import { parseEnv } from '../lib/config.js';
import { shownValue } from './secrets.js';

describe('secrets list', () => {
  it('never prints the password of a connection URL', () => {
    expect(shownValue('DATABASE_URL', 'postgresql://me:p@ss:w@db.example.com:6432/app?x=1')).toBe(
      'postgresql://me:****@db.example.com:6432/app?x=1',
    );
    expect(shownValue('API_URL', 'https://api.example.com/a@b')).toBe('https://api.example.com/a@b');
    expect(shownValue('BASEFYIO_DB_PASSWORD', 'hunter2hunter2')).not.toContain('hunter2hunter2');
  });
});

describe('parseEnv', () => {
  it('reads quoted values, export lines and values with = or #', () => {
    expect(
      parseEnv(`# note\nA="postgresql://u:p@h/db?sslmode=require"\nexport B='x y' # why\nC=a=b#c\r\nD=\nE="\n=nothing`),
    ).toEqual({ A: 'postgresql://u:p@h/db?sslmode=require', B: 'x y', C: 'a=b#c', D: '', E: '"' });
  });
});
