import { describe, expect, it } from 'vitest';
import { connectionAttempts } from './pg.js';

const remote = 'postgresql://u:p%40ss@db.example.com:6432/kb_x';

describe('connectionAttempts', () => {
  it('tries TLS first for a remote URL without sslmode', () => {
    expect(connectionAttempts(remote)).toEqual([
      { connectionString: remote, ssl: { rejectUnauthorized: false } },
      { connectionString: remote },
    ]);
  });

  it('never falls back to plain text for sslmode=require', () => {
    expect(connectionAttempts(`${remote}?sslmode=require`)).toEqual([
      { connectionString: remote, ssl: { rejectUnauthorized: false } },
    ]);
  });

  it.each(['disable', 'verify-ca', 'verify-full'])('leaves sslmode=%s to the driver', (mode) => {
    const url = `${remote}?sslmode=${mode}`;
    expect(connectionAttempts(url)).toEqual([{ connectionString: url }]);
  });

  it('leaves a local server alone', () => {
    const url = 'postgresql://u:p@localhost:5432/db';
    expect(connectionAttempts(url)).toEqual([{ connectionString: url }]);
  });
});
