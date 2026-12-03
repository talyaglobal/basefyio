import axios from 'axios';
import { KeycloakAdminService } from './keycloak-admin.service';

jest.mock('axios');
const post = axios.post as unknown as jest.Mock;

function service() {
  const cfg: Record<string, string> = {
    'keycloak.url': 'http://kc',
    'keycloak.adminClientId': 'admin-cli',
    'keycloak.adminUser': 'admin',
    'keycloak.adminPassword': 'pw',
  };
  return new KeycloakAdminService({ get: (k: string) => cfg[k] } as any) as any;
}

describe('KeycloakAdminService admin token cache', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-03T00:00:00Z'));
    post.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('does one password grant for many calls inside the token lifetime', async () => {
    post.mockResolvedValue({ data: { access_token: 't1', expires_in: 60 } });
    const s = service();
    expect(await s.getAdminAccessToken()).toBe('t1');
    expect(await s.getAdminAccessToken()).toBe('t1');
    jest.setSystemTime(Date.now() + 30_000);
    expect(await s.getAdminAccessToken()).toBe('t1');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight grant between concurrent callers', async () => {
    let release!: (v: unknown) => void;
    post.mockReturnValue(new Promise((r) => (release = r)));
    const s = service();
    const calls = [s.getAdminAccessToken(), s.getAdminAccessToken(), s.getAdminAccessToken()];
    release({ data: { access_token: 'shared', expires_in: 60 } });
    expect(await Promise.all(calls)).toEqual(['shared', 'shared', 'shared']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('asks again shortly before the token expires', async () => {
    post.mockResolvedValueOnce({ data: { access_token: 'old', expires_in: 60 } }).mockResolvedValueOnce({ data: { access_token: 'new', expires_in: 60 } });
    const s = service();
    expect(await s.getAdminAccessToken()).toBe('old');
    jest.setSystemTime(Date.now() + 50_000); // 10 s left, inside the 15 s safety margin
    expect(await s.getAdminAccessToken()).toBe('new');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not keep a token without a lifetime, and a failed grant is not cached', async () => {
    post.mockResolvedValueOnce({ data: { access_token: 'a' } }).mockResolvedValueOnce({ data: { access_token: 'b', expires_in: 60 } });
    const s = service();
    expect(await s.getAdminAccessToken()).toBe('a');
    expect(await s.getAdminAccessToken()).toBe('b');
    post.mockReset();
    const s2 = service();
    post.mockRejectedValueOnce(new Error('kc down')).mockResolvedValueOnce({ data: { access_token: 'ok', expires_in: 60 } });
    await expect(s2.getAdminAccessToken()).rejects.toThrow('kc down');
    expect(await s2.getAdminAccessToken()).toBe('ok');
  });
});
