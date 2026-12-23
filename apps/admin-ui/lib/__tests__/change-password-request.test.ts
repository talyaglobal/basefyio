import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';

describe('change password sends the current password', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(res: () => Response) {
    const fn = vi.fn(async () => res());
    vi.stubGlobal('fetch', fn);
    return fn;
  }
  const bodyOf = (fn: ReturnType<typeof vi.fn>) =>
    JSON.parse(String((fn.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body));

  it('includes currentPassword and the authenticator code', async () => {
    const f = stub(() => Response.json({ message: 'ok' }));
    await api.auth.changePassword('N3w!Password', false, { currentPassword: 'Old!Passw0rd', totp: '123456' });
    expect(String((f.mock.calls[0] as unknown as [string])[0])).toMatch(/\/auth\/change-password$/);
    expect(bodyOf(f)).toEqual({
      newPassword: 'N3w!Password',
      allowIdentityEdit: false,
      currentPassword: 'Old!Passw0rd',
      totp: '123456',
    });
  });

  it('leaves the proof out for an account that sets its first password', async () => {
    const f = stub(() => Response.json({ message: 'ok' }));
    await api.auth.changePassword('N3w!Password');
    expect(bodyOf(f)).toEqual({ newPassword: 'N3w!Password', allowIdentityEdit: false });
  });

  it('a wrong current password surfaces the code (400) without a session refresh', async () => {
    const f = stub(() =>
      Response.json({ code: 'CURRENT_PASSWORD_INVALID', message: 'Your current password is incorrect.' }, { status: 400 }),
    );
    await expect(
      api.auth.changePassword('N3w!Password', false, { currentPassword: 'wrong' }),
    ).rejects.toMatchObject({ status: 400, code: 'CURRENT_PASSWORD_INVALID', message: 'Your current password is incorrect.' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
