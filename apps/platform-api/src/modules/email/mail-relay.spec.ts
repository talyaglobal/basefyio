import { RelayRouter } from './mail-relay';

const mx = (map: Record<string, string[]>) => async (d: string) => {
  if (!map[d]) throw new Error('ENOTFOUND');
  return map[d];
};

describe('RelayRouter', () => {
  const lookup = mx({
    'outlook.com.tr': ['outlook-com-tr.olc.protection.outlook.com'],
    'acme.com': ['acme-com.mail.protection.outlook.com'],
    'gmail.com': ['gmail-smtp-in.l.google.com'],
  });

  it('sends Microsoft recipients through the relay, others not', async () => {
    const r = new RelayRouter({ mode: 'microsoft' }, lookup);
    expect(await r.shouldRelay('a@outlook.com.tr')).toBe(true);
    expect(await r.shouldRelay('a@acme.com')).toBe(true);
    expect(await r.shouldRelay('a@gmail.com')).toBe(false);
  });

  it('keeps the primary route when the MX lookup fails', async () => {
    const r = new RelayRouter({ mode: 'microsoft' }, lookup);
    expect(await r.shouldRelay('a@unknown.example')).toBe(false);
  });

  it('mode all relays everyone; a list relays only those domains', async () => {
    expect(await new RelayRouter({ mode: 'all' }, lookup).shouldRelay('a@gmail.com')).toBe(true);
    const r = new RelayRouter({ mode: 'gmail.com,@corp.example' }, lookup);
    expect(await r.shouldRelay('a@gmail.com')).toBe(true);
    expect(await r.shouldRelay('a@x.corp.example')).toBe(true);
    expect(await r.shouldRelay('a@outlook.com.tr')).toBe(false);
  });

  it('caches the lookup', async () => {
    const spy = jest.fn(lookup);
    const r = new RelayRouter({ mode: 'microsoft' }, spy);
    await r.shouldRelay('a@acme.com');
    await r.shouldRelay('b@acme.com');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
