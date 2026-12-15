import { readFileSync } from 'fs';
import { join } from 'path';
import { isPlausiblePublicHostname, isPublicAddress } from './public-address';

describe('public-address rules (shared by Flows and the functions egress proxy)', () => {
  it.each(['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '192.0.2.1', '198.51.100.7', '203.0.113.9',
    '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', '::10.0.0.1', '2001:db8::1', 'not-an-ip',
    // Security review 2026-12-15 (F3): long forms, leading zeros and other spellings of private addresses.
    '0:0:0:0:0:ffff:a9fe:a9fe', '::0:ffff:7f00:1', '0::1', '0:0:0:0:0:0:0:1', '0:0:0:0:0:0:a9fe:a9fe', '0000:0000:0000:0000:0000:ffff:7f00:0001',
    '0:0:0:0:0:ffff:127.0.0.1', '::ffff:0:7f00:1', '0:0:0:0:0:0:0:0', '::0', 'FE80::1', 'fe80:0:0:0:0:0:0:1', 'febf::1', 'fc00::1', 'fd00:ec2::254',
    '64:ff9b:1::a00:1', '0064:ff9b:0000:0000:0000:0000:a9fe:a9fe', '2002:7f00:1::', '2002:a9fe:a9fe::1', '2001:0:4136:e378::1', '2001:0db8::1', '100::1', 'ff0e::1'])(
    '%s is not public',
    (a) => expect(isPublicAddress(a)).toBe(false),
  );

  it.each(['1.1.1.1', '8.8.8.8', '91.98.11.230', '2606:4700::1111', '::ffff:1.1.1.1', '64:ff9b::101:101', '0:0:0:0:0:ffff:101:101', '2002:101:101::1', '2a00:1450:4001:80b::200e'])('%s is public', (a) => expect(isPublicAddress(a)).toBe(true));

  it('host names', () => {
    for (const h of ['api.stripe.com', 'a.b.c.example.org', '1.1.1.1']) expect(isPlausiblePublicHostname(h)).toBe(true);
    for (const h of ['localhost', 'postgres', 'x.local', 'svc.internal', 'a.localhost', '', '2130706433', 'bad_host.com']) expect(isPlausiblePublicHostname(h)).toBe(false);
  });

  it.each(['public-address.ts', 'fn-wire.ts'])('apps/fn-router/src/%s is byte-identical to this copy', (file) => {
    const here = readFileSync(join(__dirname, file), 'utf8');
    const there = readFileSync(join(__dirname, '../../../../fn-router/src', file), 'utf8');
    expect(there).toBe(here);
  });
});
