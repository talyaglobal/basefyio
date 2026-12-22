import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { providerTokenHeader } from './provider-token';

afterEach(() => vi.unstubAllGlobals());

describe('provider tokens', () => {
  it('refuses what cannot be a token', () => {
    for (const bad of ['', '  ', 'ghp_\u2019', 'ghp_a b', 'a\nb']) expect(() => providerTokenHeader(bad)).toThrow('does not look like an access token');
    expect(providerTokenHeader(' ghp_x\n')).toEqual({ 'x-provider-token': 'ghp_x' });
  });

  it('go in a header, never in the address', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    await api.integrations.listGitHubRepos('p', 'ghp_secret');
    await api.integrations.previewGitHubBranches('p', 'ghp_secret', 'acme', 'app');
    await api.integrations.listVercelProjects('p', 'ghp_secret', 'team');
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.url).not.toContain('secret');
      expect(c.headers['x-provider-token']).toBe('ghp_secret');
    }
    await expect(api.integrations.listGitHubRepos('p', '\u2019')).rejects.toThrow('does not look like an access token');
  });
});
