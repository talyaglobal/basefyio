import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { BuildfyioService } from './buildfyio.service';

const API = 'https://api.buildfyio.com/v1';

function axiosError(status: number, message: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { statusCode: status, message } },
  });
}

function build(config: Record<string, string> = {}) {
  const http = {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
  };
  const cfg = { get: (key: string) => config[key] };
  const svc = new BuildfyioService(http as any, cfg as any);
  return { svc, http };
}

describe('BuildfyioService', () => {
  describe('base URL', () => {
    it('defaults to the public API and follows BUILDFYIO_API_URL config', async () => {
      const a = build();
      expect(a.svc.baseUrl).toBe(API);
      const b = build({ 'buildfyio.apiUrl': 'http://buildfyio-api.local/v1' });
      b.http.get.mockReturnValue(of({ data: { email: 'a@b.c', orgs: [] } }));
      await b.svc.validateToken('bfy_x');
      expect(b.http.get.mock.calls[0][0]).toBe('http://buildfyio-api.local/v1/auth/me');
    });

    it('refuses an id that is not a plain path segment before any request', async () => {
      const { svc, http } = build();
      await expect(svc.fetchProjects('bfy_x', '../admin')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.getDeployments('bfy_x', 'org_1', 'p/../../x')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(http.get).not.toHaveBeenCalled();
    });
  });

  describe('validateToken', () => {
    it('sends the bearer token and maps the workspaces', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(
        of({
          data: {
            id: 'u1',
            email: 'dev@example.com',
            orgs: [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner', tier: 'pro', mfaRequired: false }],
          },
        }),
      );
      const me = await svc.validateToken('bfy_secret');
      expect(http.get).toHaveBeenCalledWith(
        `${API}/auth/me`,
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer bfy_secret' }) }),
      );
      expect(me).toEqual({
        email: 'dev@example.com',
        orgs: [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner' }],
      });
    });

    it('answers 400 for a rejected token and 502 when Buildfyio is unreachable', async () => {
      const { svc, http } = build();
      http.get.mockReturnValueOnce(throwError(() => axiosError(401, 'Unauthorized')));
      await expect(svc.validateToken('bfy_bad')).rejects.toThrow('Invalid Buildfyio token');
      http.get.mockReturnValueOnce(throwError(() => new Error('ECONNREFUSED')));
      await expect(svc.validateToken('bfy_x')).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  describe('projects and deployments', () => {
    it('maps the org project list', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(
        of({
          data: [
            {
              id: 'prj_1',
              slug: 'web',
              name: 'Web',
              framework: 'nextjs',
              gitRepoFullName: 'acme/web',
              productionBranch: 'main',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          ],
        }),
      );
      const list = await svc.fetchProjects('bfy_x', 'org_1');
      expect(http.get.mock.calls[0][0]).toBe(`${API}/orgs/org_1/projects`);
      expect(list).toEqual([
        {
          id: 'prj_1',
          slug: 'web',
          name: 'Web',
          framework: 'nextjs',
          gitRepoFullName: 'acme/web',
          productionBranch: 'main',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ]);
    });

    it('listProjects degrades to an empty list, fetchProjects reports the reason', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(throwError(() => axiosError(403, 'insufficient_scope: read')));
      await expect(svc.listProjects('bfy_x', 'org_1')).resolves.toEqual([]);
      await expect(svc.fetchProjects('bfy_x', 'org_1')).rejects.toThrow(/insufficient_scope: read/);
    });

    it('maps deployments', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(
        of({
          data: [
            {
              id: 'dep_1',
              status: 'ready',
              env: 'production',
              gitBranch: 'main',
              gitSha: 'abc1234',
              gitMessage: 'feat: x',
              previewUrl: 'https://web-abc.buildfyio.app',
              createdAt: '2026-12-02T10:00:00.000Z',
            },
          ],
        }),
      );
      const list = await svc.getDeployments('bfy_x', 'org_1', 'prj_1');
      expect(http.get.mock.calls[0][0]).toBe(`${API}/orgs/org_1/projects/prj_1/deployments`);
      expect(list).toEqual([
        {
          id: 'dep_1',
          status: 'ready',
          env: 'production',
          url: 'https://web-abc.buildfyio.app',
          commitMessage: 'feat: x',
          commitSha: 'abc1234',
          branch: 'main',
          createdAt: '2026-12-02T10:00:00.000Z',
        },
      ]);
    });
  });

  describe('upsertEnvVars', () => {
    const base = `${API}/orgs/org_1/projects/prj_1/env`;

    it('updates existing (key, target) rows in place and creates the rest on all three targets', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(
        of({
          data: [
            { id: 'env_a', key: 'PROJECT_ID', target: 'production', branch: null, environmentId: null },
            // A branch override and a custom environment row are not the target's own value.
            { id: 'env_b', key: 'PROJECT_ID', target: 'preview', branch: 'feat', environmentId: null },
            { id: 'env_c', key: 'PROJECT_ID', target: 'development', branch: null, environmentId: 'envs_1' },
          ],
        }),
      );
      http.patch.mockReturnValue(of({ data: { ok: true } }));
      http.post.mockReturnValue(of({ data: {} }));

      const result = await svc.upsertEnvVars('bfy_x', 'org_1', 'prj_1', [
        { key: 'PROJECT_ID', value: 'p1', secret: false },
        { key: 'BASEFYIO_SERVICE_ROLE_KEY', value: 'svc', secret: true },
      ]);

      expect(result).toEqual({ created: 1, updated: 1 });
      expect(http.patch).toHaveBeenCalledTimes(1);
      expect(http.patch).toHaveBeenCalledWith(`${base}/env_a`, { value: 'p1' }, expect.anything());
      const posts = http.post.mock.calls.map((c) => [c[0], c[1]]);
      expect(posts).toEqual([
        [base, { key: 'PROJECT_ID', value: 'p1', target: 'preview', secret: false }],
        [base, { key: 'PROJECT_ID', value: 'p1', target: 'development', secret: false }],
        [base, { key: 'BASEFYIO_SERVICE_ROLE_KEY', value: 'svc', target: 'production', secret: true }],
        [base, { key: 'BASEFYIO_SERVICE_ROLE_KEY', value: 'svc', target: 'preview', secret: true }],
        [base, { key: 'BASEFYIO_SERVICE_ROLE_KEY', value: 'svc', target: 'development', secret: true }],
      ]);
    });

    it('collects per-variable failures into one BadGateway', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(of({ data: [] }));
      http.post.mockImplementation((_url: string, body: any) =>
        body.key === 'DATABASE_URL' && body.target === 'preview'
          ? throwError(() => axiosError(400, 'value too long'))
          : of({ data: {} }),
      );

      const err = await svc
        .upsertEnvVars('bfy_x', 'org_1', 'prj_1', [
          { key: 'DATABASE_URL', value: 'postgres://x', secret: true },
          { key: 'DIRECT_URL', value: '', secret: true },
        ])
        .catch((e) => e);

      expect(err).toBeInstanceOf(BadGatewayException);
      expect(err.message).toContain('DATABASE_URL (preview: value too long)');
      expect(err.message).toContain('DIRECT_URL (no value available on this project)');
    });

    it('fails with BadGateway when the env list cannot be read', async () => {
      const { svc, http } = build();
      http.get.mockReturnValue(throwError(() => axiosError(403, 'insufficient_scope: env:read')));
      await expect(
        svc.upsertEnvVars('bfy_x', 'org_1', 'prj_1', [{ key: 'A', value: 'b', secret: false }]),
      ).rejects.toThrow('Buildfyio rejected the request: insufficient_scope: env:read');
      expect(http.post).not.toHaveBeenCalled();
    });
  });
});
