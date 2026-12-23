import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { VercelService } from './vercel.service';

const fail = (status?: number, message = 'nope') =>
  throwError(() => Object.assign(new Error(message), status ? { response: { status, data: { error: { message } } } } : {}));

function world() {
  const http: any = { get: jest.fn(), post: jest.fn(() => of({ data: {} })), patch: jest.fn(() => of({ data: {} })) };
  return { http, service: new VercelService(http) };
}

describe('the token check', () => {
  it('calls a token invalid only when Vercel refused it', async () => {
    const w = world();
    for (const status of [401, 403]) {
      w.http.get.mockReturnValueOnce(fail(status));
      await expect(w.service.validateToken('t')).rejects.toBeInstanceOf(BadRequestException);
    }
    for (const status of [undefined, 429, 500]) {
      w.http.get.mockReturnValueOnce(fail(status));
      await expect(w.service.validateToken('t')).rejects.toBeInstanceOf(BadGatewayException);
    }
  });

  it('never repeats the token in the message', async () => {
    const w = world();
    w.http.get.mockReturnValue(fail(500, 'boom'));
    await expect(w.service.validateToken('secret-token')).rejects.not.toThrow(/secret-token/);
  });
});

describe('sending variables', () => {
  it('updates every entry of a key it finds and creates the ones that are missing', async () => {
    const w = world();
    w.http.get.mockReturnValue(of({ data: { envs: [{ id: 'e1', key: 'A' }, { id: 'e2', key: 'A' }] } }));
    await expect(w.service.upsertEnvVars('t', 'prj', 'team', { A: '1', B: '2' })).resolves.toEqual({ created: 1, updated: 1 });
    expect(w.http.patch.mock.calls.map((c: any[]) => c[0].split('/').pop())).toEqual(['e1', 'e2']);
    expect(w.http.patch.mock.calls[0][1]).toEqual({ value: '1' });
    expect(w.http.post.mock.calls[0][1]).toMatchObject({ key: 'B', value: '2', type: 'encrypted' });
    expect(w.http.post.mock.calls[0][2].params).toEqual({ teamId: 'team' });
  });

  it('saves the others when one fails, and names the one that failed without its value', async () => {
    const w = world();
    w.http.get.mockReturnValue(of({ data: { envs: [] } }));
    w.http.post.mockReturnValueOnce(fail(400, 'too long'));
    const err: any = await w.service.upsertEnvVars('t', 'prj', null, { A: 'secret-value', B: '2', C: '' }).catch((e) => e);
    expect(err).toBeInstanceOf(BadGatewayException);
    expect(err.message).toContain('A (too long)');
    expect(err.message).toContain('C (no value available');
    expect(err.message).not.toContain('secret-value');
    expect(w.http.post).toHaveBeenCalledTimes(2);
  });

  it('keeps a project id inside its place in the address', async () => {
    const w = world();
    w.http.get.mockReturnValue(of({ data: { envs: [] } }));
    await w.service.upsertEnvVars('t', '../../v2/user?x=', null, { A: '1' });
    for (const [url] of [...w.http.get.mock.calls, ...w.http.post.mock.calls]) {
      expect(url).toContain('/projects/..%2F..%2Fv2%2Fuser%3Fx%3D/env');
    }
  });
});
