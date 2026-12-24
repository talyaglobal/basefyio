import { checkDns, DnsLookups } from './dns-check';
import { MAX_PENDING_DAYS, nextStatus } from './domain-state';
import { validateHostname, verificationRecordName, verificationRecordValue } from './hostname';
import { objectName, renderManifests } from './manifests';
import { customDomainEntitlement, planAllowsCustomDomains } from './plan-gate';
import { certificateState, isManagedName, managedObjectsFrom, MANAGED_SELECTOR } from './provisioner';

const RULES = { reservedZones: ['basefyio.com', 'nfyio.com'], platformSuffix: 'basefyio.com' };

describe('validateHostname', () => {
  it.each([
    ['api.example.com', 'api.example.com', 'custom'],
    ['  API.Example.COM. ', 'api.example.com', 'custom'],
    ['db-1.eu.customer.co.uk', 'db-1.eu.customer.co.uk', 'custom'],
    ['technoplatz.basefyio.com', 'technoplatz.basefyio.com', 'platform'],
  ])('accepts %s', (input, hostname, kind) => {
    expect(validateHostname(input, RULES)).toEqual({ ok: true, hostname, kind });
  });

  it.each([
    ['', 'Enter a hostname'],
    ['*.example.com', 'Wildcard'],
    ['https://api.example.com', 'without https://'],
    ['api.example.com:8443', 'without https://'],
    ['api.example.com/path', 'without https://'],
    ['api.exämple.com', 'Internationalised'],
    ['api.xn--exmple-cua.com', 'Internationalised'],
    ['10.0.0.1', 'IP addresses'],
    ['example.com', 'subdomain'],
    ['localhost', 'full hostname'],
    ['a..example.com', 'empty part'],
    ['-api.example.com', 'hyphen'],
    ['api_x.example.com', 'hyphen'],
    [`${'a'.repeat(64)}.example.com`, '63 characters'],
    ['api.basefyio.com', 'reserved'],
    ['db.basefyio.com', 'reserved'],
    ['x.y.basefyio.com', 'cannot contain another dot'],
    ['ab.basefyio.com', 'reserved'],
    ['basefyio.com', 'belong to the platform'],
    ['app.nfyio.com', 'belong to the platform'],
    ['evil.nfyio.com', 'belong to the platform'],
  ])('refuses %s', (input, message) => {
    const r = validateHostname(input, RULES);
    expect(r.ok).toBe(false);
    expect((r as any).error).toContain(message);
  });

  it('refuses names under the platform zone when no platform suffix is offered', () => {
    const r = validateHostname('technoplatz.basefyio.com', { reservedZones: ['basefyio.com'] });
    expect(r.ok).toBe(false);
  });

  it('refuses non-strings', () => {
    expect(validateHostname(42, RULES).ok).toBe(false);
    expect(validateHostname(undefined, RULES).ok).toBe(false);
  });

  it('names the verification record', () => {
    expect(verificationRecordName('api.example.com')).toBe('_basefyio-challenge.api.example.com');
    expect(verificationRecordValue('tok')).toBe('basefyio-domain-verification=tok');
  });
});

describe('domain state machine', () => {
  const created = new Date('2026-12-01T00:00:00Z');
  const soon = new Date('2026-12-02T00:00:00Z');
  const late = new Date(created.getTime() + (MAX_PENDING_DAYS + 1) * 86400_000);

  it('verifies when both records are found', () => {
    expect(nextStatus('pending_dns', { type: 'dns_checked', check: { txt: true, route: true }, now: soon, createdAt: created })).toEqual({
      status: 'verified',
      error: null,
    });
  });

  it('keeps waiting with the reason while a record is missing', () => {
    const t = nextStatus('pending_dns', { type: 'dns_checked', check: { txt: true, route: false, detail: 'no CNAME' }, now: soon, createdAt: created });
    expect(t).toEqual({ status: 'pending_dns', error: 'no CNAME' });
  });

  it('fails after the waiting period', () => {
    const t = nextStatus('pending_dns', { type: 'dns_checked', check: { txt: false, route: true }, now: late, createdAt: created });
    expect(t?.status).toBe('failed');
  });

  it('ignores a DNS result once verified', () => {
    expect(nextStatus('active', { type: 'dns_checked', check: { txt: false, route: false }, now: soon, createdAt: created })).toBeNull();
  });

  it('moves verified -> issuing -> active', () => {
    expect(nextStatus('verified', { type: 'provision_requested' })?.status).toBe('issuing');
    expect(nextStatus('pending_dns', { type: 'provision_requested' })).toBeNull();
    expect(nextStatus('issuing', { type: 'certificate', ready: false, message: 'waiting' })).toEqual({ status: 'issuing', error: 'waiting' });
    expect(nextStatus('issuing', { type: 'certificate', ready: true })?.status).toBe('active');
    expect(nextStatus('issuing', { type: 'certificate', ready: false, failed: true, message: 'rate limited' })).toEqual({
      status: 'failed',
      error: 'rate limited',
    });
  });

  it('lets only a failed domain retry', () => {
    expect(nextStatus('failed', { type: 'retry' })?.status).toBe('pending_dns');
    expect(nextStatus('active', { type: 'retry' })).toBeNull();
  });
});

describe('planAllowsCustomDomains (default deny while the add-on has no price)', () => {
  it.each([
    [null, false],
    [{ name: 'free', priceMonthly: 0 }, false],
    [{ name: 'legacy', priceMonthly: 0 }, false],
    // Paid plans do not include it by name or price: the price is not decided.
    [{ name: 'pro', priceMonthly: 2500 }, false],
    [{ name: 'business', priceMonthly: 0 }, false],
    [{ name: 'Enterprise' }, false],
    [{ name: 'acme-contract', features: { enterprise: true } }, false],
    [{ name: 'custom-paid', priceMonthly: 900 }, false],
    [{ name: 'pro', features: { customDomains: 'true' } }, false],
    [{ name: 'pro', features: ['customDomains'] }, false],
    [{ name: 'free', features: { customDomains: true } }, true],
    [{ name: 'pro', priceMonthly: 2500, features: { customDomains: false } }, false],
  ])('%j -> %s', (plan, allowed) => {
    expect(planAllowsCustomDomains(plan as any)).toBe(allowed);
  });
});

describe('customDomainEntitlement', () => {
  it('denies without a team, without a plan and on an ordinary paid plan', () => {
    expect(customDomainEntitlement({ teamId: null, plan: { name: 'x', features: { customDomains: true } }, allowedTeams: ['t1'] })).toEqual({ allowed: false, source: null });
    expect(customDomainEntitlement({ teamId: 't1', plan: null })).toEqual({ allowed: false, source: null });
    expect(customDomainEntitlement({ teamId: 't1', plan: { name: 'business', priceMonthly: 9900 } })).toEqual({ allowed: false, source: null });
  });

  it('allows a plan that sets the flag, and a team on the operator list', () => {
    expect(customDomainEntitlement({ teamId: 't1', plan: { name: 'pro', features: { customDomains: true } } })).toEqual({ allowed: true, source: 'plan_feature' });
    expect(customDomainEntitlement({ teamId: 't1', plan: null, allowedTeams: ['t0', 't1'] })).toEqual({ allowed: true, source: 'team_allowlist' });
    expect(customDomainEntitlement({ teamId: 't1', plan: { name: 'pro', features: { customDomains: false } }, allowedTeams: ['t1'] }).allowed).toBe(true);
    expect(customDomainEntitlement({ teamId: 't2', plan: null, allowedTeams: ['t1'] }).allowed).toBe(false);
  });
});

function fakeDns(records: { txt?: Record<string, string[][]>; cname?: Record<string, string[]>; a?: Record<string, string[]> }): DnsLookups {
  const get = <T>(m: Record<string, T[]> | undefined, n: string) => (m?.[n] ? Promise.resolve(m[n]) : Promise.reject(new Error('ENOTFOUND')));
  return {
    txt: (n) => get(records.txt, n),
    cname: (n) => get(records.cname, n),
    a: (n) => get(records.a, n),
    aaaa: () => Promise.reject(new Error('ENODATA')),
  };
}

describe('checkDns', () => {
  const base = { hostname: 'api.example.com', token: 'tok', target: 'domains.basefyio.com' };

  it('passes with the TXT token and a CNAME to the target', async () => {
    const dns = fakeDns({
      txt: { '_basefyio-challenge.api.example.com': [['basefyio-domain-', 'verification=tok']] },
      cname: { 'api.example.com': ['Domains.Basefyio.com.'] },
    });
    await expect(checkDns(dns, base)).resolves.toEqual({ txt: true, route: true });
  });

  it('accepts a flattened record with the same addresses', async () => {
    const dns = fakeDns({
      txt: { '_basefyio-challenge.api.example.com': [['basefyio-domain-verification=tok']] },
      a: { 'api.example.com': ['91.98.11.230'], 'domains.basefyio.com': ['91.98.11.230'] },
    });
    await expect(checkDns(dns, base)).resolves.toEqual({ txt: true, route: true });
  });

  it('refuses addresses the target does not have, and a wrong token', async () => {
    const dns = fakeDns({
      txt: { '_basefyio-challenge.api.example.com': [['basefyio-domain-verification=other']] },
      a: { 'api.example.com': ['91.98.11.230', '1.2.3.4'], 'domains.basefyio.com': ['91.98.11.230'] },
    });
    const r = await checkDns(dns, base);
    expect(r.txt).toBe(false);
    expect(r.route).toBe(false);
    expect(r.detail).toContain('TXT record');
  });

  it('says where a CNAME points instead', async () => {
    const dns = fakeDns({ cname: { 'api.example.com': ['elsewhere.net'] } });
    const r = await checkDns(dns, { ...base, skipTxt: true });
    expect(r).toMatchObject({ txt: true, route: false });
    expect(r.detail).toContain('elsewhere.net');
  });
});

describe('manifests', () => {
  const opts = {
    namespace: 'basefyio-app',
    serviceName: 'api',
    servicePort: 4000,
    issuerKind: 'Issuer' as const,
    issuerName: 'basefyio-custom-domains',
    platformIssuer: 'letsencrypt-production',
  };

  it('names objects from the id, never from the hostname', () => {
    expect(objectName('3F2A1B4C-1111-2222-3333-444455556666')).toBe('custom-domain-3f2a1b4c111122223333');
    expect(() => objectName('---')).toThrow();
  });

  it('renders a Certificate and an Ingress for a customer domain on the HTTP-01 issuer', () => {
    const { certificate, ingress } = renderManifests({ id: 'abc', hostname: 'api.example.com', kind: 'custom', projectId: 'p1' }, opts);
    expect(certificate.spec).toMatchObject({
      secretName: 'custom-domain-abc-tls',
      dnsNames: ['api.example.com'],
      issuerRef: { kind: 'Issuer', name: 'basefyio-custom-domains' },
    });
    expect(ingress.spec.rules[0].host).toBe('api.example.com');
    expect(ingress.spec.tls[0]).toEqual({ hosts: ['api.example.com'], secretName: 'custom-domain-abc-tls' });
    expect(ingress.spec.rules[0].http.paths[0].backend.service).toEqual({ name: 'api', port: { number: 4000 } });
    expect(ingress.metadata.annotations['cert-manager.io/cluster-issuer']).toBeUndefined();
  });

  it('uses the platform ClusterIssuer for a platform name', () => {
    const { certificate } = renderManifests({ id: 'abc', hostname: 'techno.basefyio.com', kind: 'platform', projectId: 'p1' }, opts);
    expect(certificate.spec.issuerRef).toEqual({ kind: 'ClusterIssuer', name: 'letsencrypt-production' });
  });
});

describe('certificateState', () => {
  it('reads Ready, waiting and repeated failure', () => {
    expect(certificateState({ status: { conditions: [{ type: 'Ready', status: 'True' }] } })).toEqual({ ready: true, failed: false });
    expect(certificateState({ status: { conditions: [{ type: 'Ready', status: 'False', message: 'Issuing' }] } })).toEqual({
      ready: false,
      failed: false,
      message: 'Issuing',
    });
    expect(certificateState({ status: { failedIssuanceAttempts: 3, conditions: [] } }).failed).toBe(true);
    expect(certificateState(null)).toEqual({ ready: false, failed: false, message: undefined });
  });
});

describe('managed cluster objects (orphan sweep)', () => {
  it('lists only objects named like a custom domain, with their age', () => {
    const list = {
      items: [
        { metadata: { name: 'custom-domain-abc123', creationTimestamp: '2026-12-01T00:00:00Z' } },
        { metadata: { name: 'api', creationTimestamp: '2026-12-01T00:00:00Z' } },
        { metadata: { name: 'custom-domain-x', creationTimestamp: 'not a date' } },
        { metadata: {} },
      ],
    };
    expect(managedObjectsFrom('Ingress', list)).toEqual([
      { kind: 'Ingress', name: 'custom-domain-abc123', createdAt: new Date('2026-12-01T00:00:00Z') },
      { kind: 'Ingress', name: 'custom-domain-x', createdAt: null },
    ]);
    expect(managedObjectsFrom('Certificate', null)).toEqual([]);
  });

  it('refuses names that are not ours', () => {
    expect(isManagedName('custom-domain-3f2a1b4c111122223333')).toBe(true);
    expect(isManagedName('api')).toBe(false);
    expect(isManagedName('custom-domain-')).toBe(false);
    expect(isManagedName('custom-domain-abc/../api')).toBe(false);
  });

  it('selects by the labels every rendered object carries, and the Ingress has no app label', () => {
    const { certificate, ingress } = renderManifests(
      { id: 'abc', hostname: 'api.example.com', kind: 'custom', projectId: 'p1' },
      { namespace: 'basefyio-app', serviceName: 'api', servicePort: 4000, issuerKind: 'Issuer', issuerName: 'i', platformIssuer: 'p' },
    );
    for (const obj of [certificate, ingress]) {
      for (const pair of MANAGED_SELECTOR.split(',')) {
        const [k, v] = pair.split('=');
        expect(obj.metadata.labels[k]).toBe(v);
      }
    }
    expect(ingress.metadata.labels.app).toBeUndefined();
  });
});
