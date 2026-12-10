import { afterEach, describe, expect, it } from 'vitest';
import Conf from 'conf';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { USER_CONFIG_OPTIONS, hardenUserConfigPermissions } from './config';

// The user config holds the CLI's access and refresh tokens: only its owner may read it.
const posix = process.platform !== 'win32';
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'bf-cli-conf-'));
  dirs.push(d);
  return d;
};
const mode = (p: string) => statSync(p).mode & 0o777;

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe.runIf(posix)('user config permissions', () => {
  it('writes a new config file readable by its owner only', () => {
    const cwd = tmp();
    const conf = new Conf<{ accessToken?: string }>({ ...USER_CONFIG_OPTIONS, cwd });
    conf.set('accessToken', 'secret');
    expect(mode(conf.path) & 0o077).toBe(0);
  });

  it('tightens an existing world-readable file to 0600 and its folder to 0700', () => {
    const dir = path.join(tmp(), 'basefyio-nodejs');
    mkdirSync(dir, { mode: 0o777 });
    chmodSync(dir, 0o777);
    const file = path.join(dir, 'config.json');
    writeFileSync(file, '{"accessToken":"secret"}');
    chmodSync(file, 0o666);

    hardenUserConfigPermissions(file);

    expect(mode(file) & 0o077).toBe(0);
    expect(mode(file)).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
  });

  it('creates a missing folder 0700 and does not fail without a file', () => {
    const dir = path.join(tmp(), 'nested', 'basefyio-nodejs');
    expect(() => hardenUserConfigPermissions(path.join(dir, 'config.json'))).not.toThrow();
    expect(mode(dir) & 0o077).toBe(0);
  });
});
