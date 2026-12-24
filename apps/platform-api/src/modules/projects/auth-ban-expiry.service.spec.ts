import { AuthBanExpiryService, banEnd } from './auth-ban-expiry.service';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const past = '2026-12-23T11:59:00.000Z';
const later = '2026-12-24T12:00:00.000Z';

function build(users: Record<string, { enabled: boolean; banned_until?: string }>, failing: Record<string, unknown> = {}) {
  const scores = new Map<string, number>();
  const client = {
    zadd: jest.fn(async (_k: string, score: number, m: string) => void scores.set(m, score)),
    zrem: jest.fn(async (_k: string, m: string) => void scores.delete(m)),
    zrangebyscore: jest.fn(async (_k: string, _min: string, max: number) =>
      [...scores].filter(([, v]) => v <= max).sort((a, b) => a[1] - b[1]).map(([m]) => m),
    ),
  };
  const keycloak = {
    getRealmUserRepresentation: jest.fn(async (_r: string, id: string) => {
      if (failing[id]) throw failing[id];
      const u = users[id];
      return u ? { id, enabled: u.enabled, attributes: u.banned_until ? { banned_until: [u.banned_until] } : {} } : null;
    }),
    updateRealmUser: jest.fn(async (_r: string, id: string, d: { enabled: boolean }) => {
      users[id] = { enabled: d.enabled };
    }),
  };
  const svc = new AuthBanExpiryService({ getDurableClient: () => client } as any, keycloak as any);
  return { svc, scores, keycloak, users };
}

describe('AuthBanExpiryService', () => {
  it('lifts a ban when its time is over, and not before', async () => {
    const { svc, users, scores } = build({ a: { enabled: false, banned_until: later } });
    await svc.schedule('r', 'a', Date.parse(later));
    expect(await svc.liftEnded(NOW)).toBe(0);
    expect(users.a.enabled).toBe(false);
    expect(await svc.liftEnded(Date.parse(later) + 1)).toBe(1);
    expect(users.a.enabled).toBe(true);
    expect(scores.size).toBe(0);
  });

  it('leaves a user alone who was disabled by hand since', async () => {
    const { svc, keycloak, scores } = build({ a: { enabled: false } });
    await svc.schedule('r', 'a', Date.parse(past));
    expect(await svc.liftEnded(NOW)).toBe(0);
    expect(keycloak.updateRealmUser).not.toHaveBeenCalled();
    expect(scores.size).toBe(0);
  });

  it('waits for the new end of a ban that was made longer', async () => {
    const { svc, users, scores } = build({ a: { enabled: false, banned_until: later } });
    await svc.schedule('r', 'a', Date.parse(past));
    expect(await svc.liftEnded(NOW)).toBe(0);
    expect(users.a.enabled).toBe(false);
    expect(scores.get('r|a')).toBe(Date.parse(later));
  });

  it('forgets users of a deleted project, and tries again when the auth server does not answer', async () => {
    const { svc, users, scores } = build(
      { ok: { enabled: false, banned_until: past } },
      { gone: { response: { status: 404 } }, down: new Error('no answer') },
    );
    for (const id of ['gone', 'down', 'ok']) await svc.schedule('r', id, Date.parse(past));
    expect(await svc.liftEnded(NOW)).toBe(1);
    expect(users.ok.enabled).toBe(true);
    expect([...scores.keys()]).toEqual(['r|down']);
    expect(scores.get('r|down')).toBeGreaterThan(NOW);
  });

  it('reads the end of a ban', () => {
    expect(banEnd(null, NOW)).toBeNull();
    expect(banEnd(past, NOW)).toBeNull();
    expect(banEnd('nonsense', NOW)).toBeNull();
    expect(banEnd(later, NOW)).toBe(Date.parse(later));
    expect(banEnd('infinity', NOW)).toBe(Infinity);
  });
});
