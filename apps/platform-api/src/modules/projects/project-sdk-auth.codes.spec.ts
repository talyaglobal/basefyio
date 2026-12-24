import { BadRequestException, HttpException } from '@nestjs/common';
import { createHash } from 'crypto';
import { ProjectSdkAuthService } from './project-sdk-auth.service';

/**
 * Reset and verification codes: a six-digit code alone used to
 * reset whichever account it belonged to, with no limit on guesses.
 */
const hash = (e: string) => createHash('sha256').update(e.trim().toLowerCase()).digest('hex').slice(0, 32);

function build(codes: Record<string, unknown> = {}) {
  const store = new Map<string, string>(Object.entries(codes).map(([k, v]) => [k, JSON.stringify(v)]));
  const redis = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
  };
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  svc.redis = redis;
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.authConfig = { getOrCreate: jest.fn(async () => ({ minPasswordLength: 8 })) };
  svc.keycloak = {
    resetRealmUserPassword: jest.fn(async () => undefined),
    getRealmUserById: jest.fn(async () => ({ email: 'old@example.com' })),
    setEmailVerified: jest.fn(async () => undefined),
  };
  svc.getProject = jest.fn(async () => ({ id: 'p1', name: 'P' }));
  svc.sendEmail = jest.fn(async () => undefined);
  return { svc, store };
}

const CODE = { userId: 'u1', realmName: 'r', projectId: 'p1', emailHash: hash('ada@example.com') };

describe('reset-password codes', () => {
  it('resets with the right code and address, once', async () => {
    const { svc, store } = build({ 'reset_password:p1:123456': CODE });
    await svc.resetPassword('p1', '123456', 'new-password-1', 'Ada@Example.com');
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledWith('r', 'u1', 'new-password-1');
    expect(store.has('reset_password:p1:123456')).toBe(false);
  });

  it('refuses a valid code sent with another address', async () => {
    const { svc } = build({ 'reset_password:p1:123456': CODE });
    await expect(svc.resetPassword('p1', '123456', 'new-password-1', 'eve@example.com')).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.keycloak.resetRealmUserPassword).not.toHaveBeenCalled();
  });

  it('ends after five wrong codes for an address, even if the sixth is right', async () => {
    const { svc } = build({ 'reset_password:p1:123456': CODE });
    for (let i = 0; i < 5; i++) {
      await expect(svc.resetPassword('p1', String(100000 + i), 'new-password-1', 'ada@example.com')).rejects.toBeInstanceOf(BadRequestException);
    }
    const sixth = svc.resetPassword('p1', '123456', 'new-password-1', 'ada@example.com');
    await expect(sixth).rejects.toBeInstanceOf(HttpException);
    await expect(sixth).rejects.toMatchObject({ status: 429 });
    expect(svc.keycloak.resetRealmUserPassword).not.toHaveBeenCalled();
  });

  it('keeps the code-only path for older clients, closed after twenty wrong codes per project', async () => {
    const { svc } = build({ 'reset_password:p1:123456': CODE });
    for (let i = 0; i < 20; i++) {
      await expect(svc.resetPassword('p1', String(200000 + i), 'new-password-1')).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(svc.resetPassword('p1', '123456', 'new-password-1')).rejects.toMatchObject({ status: 429 });
    // The address path still works for the real owner.
    await svc.resetPassword('p1', '123456', 'new-password-1', 'ada@example.com');
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledTimes(1);
  });

  it('accepts a code issued before addresses were recorded when the address is the user\'s', async () => {
    const { svc } = build({ 'reset_password:p1:654321': { userId: 'u1', realmName: 'r', projectId: 'p1' } });
    await expect(svc.resetPassword('p1', '654321', 'new-password-1', 'someone@example.com')).rejects.toBeInstanceOf(BadRequestException);
    await svc.resetPassword('p1', '654321', 'new-password-1', 'old@example.com');
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledTimes(1);
  });
});

describe('verify-email codes', () => {
  it('binds the code to the address the same way', async () => {
    const { svc } = build({ 'verify_email:p1:111111': CODE });
    await expect(svc.verifyEmail('p1', '111111', 'eve@example.com')).rejects.toBeInstanceOf(BadRequestException);
    await svc.verifyEmail('p1', '111111', 'ada@example.com');
    expect(svc.keycloak.setEmailVerified).toHaveBeenCalledWith('r', 'u1');
  });
});

describe('magic-link codes', () => {
  it('needs the right address too', async () => {
    const { svc } = build({ 'magic_link:p1:222222': CODE });
    svc.keycloak.getRealmUserById = jest.fn(async () => ({ email: 'ada@example.com', emailVerified: true }));
    await expect(svc.verifyMagicLink('p1', '222222', 'eve@example.com')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.verifyMagicLink('p1', '222222', 'ada@example.com')).resolves.toMatchObject({ userId: 'u1' });
  });
});


describe('a project that sends its own mail', () => {
  it('gets no auth e-mail from the platform', async () => {
    const svc: any = Object.create(ProjectSdkAuthService.prototype);
    svc.logger = { debug: jest.fn(), warn: jest.fn() };
    svc.authConfig = { getRaw: jest.fn(async () => ({ emailProvider: 'none' })) };
    svc.email = { sendRawHtml: jest.fn() };
    svc.sendDefaultEmail = jest.fn();
    svc.sendViaSmtp = jest.fn();
    for (const type of ['verify', 'reset', 'magic_link', 'invite', 'welcome', 'change_email', 'reauth']) {
      await svc.sendProjectEmail('p1', 'ada@example.com', 'P', type, { otp: '123456' });
    }
    expect(svc.email.sendRawHtml).not.toHaveBeenCalled();
    expect(svc.sendDefaultEmail).not.toHaveBeenCalled();
    expect(svc.sendViaSmtp).not.toHaveBeenCalled();
  });
});

describe('a project on tsmartsend', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('sends its auth mail through the tsmartsend API, not SMTP or the platform mailer', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'm1' }) });
    global.fetch = fetchMock as never;
    const svc: any = Object.create(ProjectSdkAuthService.prototype);
    svc.logger = { debug: jest.fn(), warn: jest.fn() };
    svc.authConfig = {
      getRaw: jest.fn(async () => ({ emailProvider: 'tsmartsend', tsmartsendApiKey: 'ts_projectkey123', senderEmail: 'hi@app.test', senderName: 'App' })),
    };
    svc.email = { sendRawHtml: jest.fn() };
    svc.sendDefaultEmail = jest.fn();
    svc.sendViaSmtp = jest.fn();
    await svc.sendProjectEmail('p1', 'ada@example.com', 'P', 'verify', { otp: '123456', default_html: '<b>{{otp}}</b>' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://send.tsmart.ai/emails');
    expect(init.headers.authorization).toBe('Bearer ts_projectkey123');
    expect(JSON.parse(init.body)).toMatchObject({ from: 'App <hi@app.test>', to: ['ada@example.com'], html: '<b>123456</b>' });
    expect(svc.sendViaSmtp).not.toHaveBeenCalled();
    expect(svc.email.sendRawHtml).not.toHaveBeenCalled();
  });
});

describe('a project on its own SMTP provider without a template', () => {
  it('sends the whole default mail, not only the code', async () => {
    const svc: any = Object.create(ProjectSdkAuthService.prototype);
    svc.logger = { debug: jest.fn(), warn: jest.fn() };
    svc.authConfig = { getRaw: jest.fn(async () => ({ emailProvider: 'ses', sesAccessKey: 'AK', sesSecretKey: 'secret', sesRegion: 'eu-west-1' })) };
    svc.sendViaSmtp = jest.fn();
    await svc.sendProjectEmail('p1', 'ada@example.com', 'Acme', 'invite', { invite_url: 'https://api.example.test/invite?otp=1' });
    const [, smtp, to, , , html] = svc.sendViaSmtp.mock.calls[0];
    expect(to).toBe('ada@example.com');
    expect(html).toContain('https://api.example.test/invite?otp=1');
    expect(smtp).toMatchObject({ host: 'email-smtp.eu-west-1.amazonaws.com', user: 'AK' });
    expect(smtp.pass).toHaveLength(44);
  });
});

describe('reauthentication codes are bound to the calling user (audit 2026-12-21, N7)', () => {
  const REAUTH = { userId: 'u1', realmName: 'r', projectId: 'p1' };
  function asUser(id: string, codes: Record<string, unknown> = { 'reauth:p1:123456': REAUTH }) {
    const b = build(codes);
    b.svc.getUserFromToken = jest.fn(async () => ({ id, email: `${id}@example.com` }));
    return b;
  }

  it('confirms the caller\'s own code once', async () => {
    const { svc, store } = asUser('u1');
    await expect(svc.verifyReauth('p1', 'tok-u1', '123456')).resolves.toEqual({
      message: 'Reauthentication successful',
      userId: 'u1',
      verified: true,
    });
    expect(store.has('reauth:p1:123456')).toBe(false);
    await expect(svc.verifyReauth('p1', 'tok-u1', '123456')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses another user\'s code and leaves it usable for its owner', async () => {
    const { svc, store } = asUser('eve');
    await expect(svc.verifyReauth('p1', 'tok-eve', '123456')).rejects.toBeInstanceOf(BadRequestException);
    expect(store.has('reauth:p1:123456')).toBe(true);
  });

  it('ends after five wrong codes for the user, even if the sixth is right', async () => {
    const { svc } = asUser('u1');
    for (let i = 0; i < 5; i++) {
      await expect(svc.verifyReauth('p1', 'tok-u1', String(300000 + i))).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(svc.verifyReauth('p1', 'tok-u1', '123456')).rejects.toMatchObject({ status: 429 });
  });

  it('refuses without a valid user token', async () => {
    const { svc } = build({ 'reauth:p1:123456': REAUTH });
    svc.getUserFromToken = jest.fn(async () => {
      throw new HttpException('Invalid token', 401);
    });
    await expect(svc.verifyReauth('p1', 'anon-key', '123456')).rejects.toMatchObject({ status: 401 });
  });
});
