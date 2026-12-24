import { ipInAny, ipInCidr, MAX_ALLOWED_CIDRS, parseCidr, parseCidrList } from './cidr';

describe('parseCidr', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7/32'],
    ['203.0.113.0/24', '203.0.113.0/24'],
    ['2001:DB8::/32', '2001:db8::/32'],
    ['::1', '::1/128'],
    [' 10.0.0.0/8 ', '10.0.0.0/8'],
  ])('accepts %s', (input, want) => {
    expect(parseCidr(input)).toEqual({ ok: true, cidr: want });
  });

  it.each(['', 'nope', '300.1.1.1', '1.2.3.4/33', '1.2.3.4/-1', '1.2.3.4/x', '2001:db8::/129', '1.2.3.4/8/8', 'fe80::1%eth0', 5, null])(
    'rejects %p',
    (input) => {
      expect(parseCidr(input).ok).toBe(false);
    },
  );
});

describe('parseCidrList', () => {
  it('normalises and removes duplicates', () => {
    expect(parseCidrList(['1.2.3.4', '1.2.3.4/32', '10.0.0.0/8'])).toEqual({ cidrs: ['1.2.3.4/32', '10.0.0.0/8'] });
  });
  it('names the first bad entry', () => {
    expect(parseCidrList(['1.2.3.4', 'bad']).error).toMatch(/"bad"/);
  });
  it('caps the number of ranges', () => {
    const many = Array.from({ length: MAX_ALLOWED_CIDRS + 1 }, (_, i) => `10.0.${i}.1`);
    expect(parseCidrList(many).error).toMatch(/at most/);
  });
  it('refuses a non-array', () => {
    expect(parseCidrList('1.2.3.4').error).toBeDefined();
  });
  it('says what is wrong as an id beside the English sentence', () => {
    expect(parseCidrList(['x.y'])).toMatchObject({ error: '"x.y" is not an IPv4 or IPv6 address', problem: { problem: 'address', value: 'x.y' } });
    expect(parseCidrList(['1.2.3.4/40']).problem).toEqual({ problem: 'prefix_max', value: '1.2.3.4/40', max: 32 });
    expect(parseCidrList(['1.2.3.4/8/8']).problem).toEqual({ problem: 'slashes', value: '1.2.3.4/8/8' });
    expect(parseCidrList(['']).problem).toEqual({ problem: 'length', value: '' });
    expect(parseCidrList(new Array(5000).fill('1.2.3.4')).problem).toMatchObject({ problem: 'too_many' });
  });
});

describe('ipInCidr', () => {
  it('matches IPv4 ranges', () => {
    expect(ipInCidr('203.0.113.9', '203.0.113.0/24')).toBe(true);
    expect(ipInCidr('203.0.114.9', '203.0.113.0/24')).toBe(false);
    expect(ipInCidr('1.2.3.4', '0.0.0.0/0')).toBe(true);
    expect(ipInCidr('1.2.3.4', '1.2.3.4/32')).toBe(true);
    expect(ipInCidr('1.2.3.5', '1.2.3.4/32')).toBe(false);
  });
  it('matches IPv6 ranges', () => {
    expect(ipInCidr('2001:db8::1', '2001:db8::/32')).toBe(true);
    expect(ipInCidr('2001:db9::1', '2001:db8::/32')).toBe(false);
    expect(ipInCidr('::1', '::1/128')).toBe(true);
  });
  it('treats an IPv4-mapped IPv6 client as IPv4', () => {
    expect(ipInCidr('::ffff:203.0.113.9', '203.0.113.0/24')).toBe(true);
  });
  it('never mixes the two families', () => {
    expect(ipInCidr('203.0.113.9', '2001:db8::/32')).toBe(false);
    expect(ipInCidr('2001:db8::1', '203.0.113.0/24')).toBe(false);
  });
  it('ipInAny is false for a missing address', () => {
    expect(ipInAny(undefined, ['0.0.0.0/0'])).toBe(false);
    expect(ipInAny('1.2.3.4', ['9.9.9.9/32', '1.2.3.0/24'])).toBe(true);
  });
});
