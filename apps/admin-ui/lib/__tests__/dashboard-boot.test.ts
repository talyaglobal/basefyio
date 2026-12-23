import { describe, expect, it, vi } from 'vitest';
import { resolveDashboardTeam, type DashboardBootApi } from '../dashboard-boot';

function fakeApi(over: { me?: () => Promise<unknown>; list?: () => Promise<any[]> } = {}) {
  const calls: string[] = [];
  const api: DashboardBootApi = {
    auth: { me: () => { calls.push('me'); return over.me?.() ?? Promise.resolve({}); } },
    teams: {
      list: () => { calls.push('teams'); return over.list?.() ?? Promise.resolve([{ id: 'a' }] as any[]); },
      getActive: () => { calls.push('active'); return Promise.resolve({ teamId: 'z' }); },
    },
  };
  return { api, calls };
}

describe('resolveDashboardTeam', () => {
  it('opens a remembered team without waiting for /auth/me', async () => {
    const { api, calls } = fakeApi({ me: () => new Promise(() => undefined) });
    await expect(resolveDashboardTeam(api, 'a', vi.fn())).resolves.toEqual({ teamId: 'a', teams: [{ id: 'a' }] });
    expect(calls).toEqual(['me', 'teams']);
  });

  it('waits for /auth/me before anything else on a first visit (it creates the account)', async () => {
    let created!: () => void;
    const { api, calls } = fakeApi({ me: () => new Promise((r) => { created = () => r({}); }) });
    const result = resolveDashboardTeam(api, undefined, vi.fn());
    await Promise.resolve();
    expect(calls).toEqual(['me']);
    created();
    await expect(result).resolves.toEqual({ teamId: 'z', teams: null });
    expect(calls).toEqual(['me', 'active']);
  });

  it('forgets a remembered team the account does not have, and still waits for /auth/me', async () => {
    let created!: () => void;
    const { api, calls } = fakeApi({ me: () => new Promise((r) => { created = () => r({}); }), list: async () => [] });
    const forget = vi.fn();
    const result = resolveDashboardTeam(api, 'gone', forget);
    await new Promise((r) => setTimeout(r, 0));
    expect(forget).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['me', 'teams']);
    created();
    await expect(result).resolves.toMatchObject({ teamId: 'z' });
  });

  it('keeps the remembered team when the list could not be read, and rejects when nothing answers', async () => {
    const { api } = fakeApi({ list: () => Promise.reject(new Error('502')) });
    api.teams.getActive = () => Promise.reject(new Error('502'));
    const forget = vi.fn();
    await expect(resolveDashboardTeam(api, 'a', forget)).rejects.toThrow('502');
    expect(forget).not.toHaveBeenCalled();
  });
});
