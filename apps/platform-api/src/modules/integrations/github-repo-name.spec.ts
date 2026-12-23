import { of, throwError } from 'rxjs';
import { GitHubService } from './github.service';
import { IntegrationsService } from './integrations.service';

const BAD: Array<[string, string]> = [['..', 'user'], ['acme', '..'], ['.', 'x'], ['acme/../..', 'user'], ['acme', 'app/../../user'], ['acme', 'app?x=1'], ['acme', 'a#b'], ['', 'app']];

function github() {
  const http = { get: jest.fn((_url: string) => of({ data: [] })) };
  return { http, svc: new GitHubService(http as any) };
}

describe('repository names in GitHub addresses', () => {
  it.each(BAD)('owner "%s", repo "%s" never reaches GitHub', async (owner, repo) => {
    const { http, svc } = github();
    expect(await svc.getCommits('t', owner, repo)).toEqual([]);
    expect(await svc.getBranches('t', owner, repo)).toEqual([]);
    expect(http.get).not.toHaveBeenCalled();
  });

  it.each([['acme', 'my.app_1'], ['user_corp', '.github'], ['a-b', 'x..y']])('owner "%s", repo "%s" is asked for as it is', async (owner, repo) => {
    const { http, svc } = github();
    await svc.getCommits('t', owner, repo);
    await svc.getBranches('t', owner, repo);
    expect(http.get.mock.calls.map((c) => c[0])).toEqual([
      `https://api.github.com/repos/${owner}/${repo}/commits`,
      `https://api.github.com/repos/${owner}/${repo}/branches`,
    ]);
  });

  it('connecting refuses such a name before anything is stored', async () => {
    const svc: any = Object.create(IntegrationsService.prototype);
    svc.getProjectWithAccess = jest.fn(async () => ({ id: 'p', teamId: 't' }));
    svc.prisma = { project: { update: jest.fn() } };
    svc.github = { validateToken: jest.fn() };
    await expect(svc.connectGitHub('p', 'u', { token: 'x', owner: '..', repo: 'user' })).rejects.toMatchObject({ status: 400 });
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });
});

describe('repository list', () => {
  const page = Array.from({ length: 100 }, (_, i) => ({ id: i, name: `r${i}`, owner: { login: 'acme' } }));

  it('a GitHub failure is a 502 that says what to do, not a 500', async () => {
    const limited = { response: { status: 403, headers: { 'x-ratelimit-remaining': '0' } }, message: 'x' };
    const svc = (err: unknown) => new GitHubService({ get: () => throwError(() => err) } as any);
    await expect(svc(limited).listRepos('t')).rejects.toMatchObject({ status: 502, message: expect.stringContaining('limiting') });
    await expect(svc(new Error('ETIMEDOUT')).listRepos('t')).rejects.toMatchObject({ status: 502 });
  });

  it('keeps the pages already read when a later one fails', async () => {
    const get = jest.fn().mockReturnValueOnce(of({ data: page })).mockReturnValueOnce(throwError(() => new Error('x')));
    expect(await new GitHubService({ get } as any).listRepos('t')).toHaveLength(100);
  });
});
