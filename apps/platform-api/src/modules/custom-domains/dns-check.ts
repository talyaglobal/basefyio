import { Resolver } from 'dns/promises';
import type { DnsCheck } from './domain-state';
import { verificationRecordName, verificationRecordValue } from './hostname';

/** The DNS lookups the check needs; injected so the logic is testable without a network. */
export interface DnsLookups {
  txt(name: string): Promise<string[][]>;
  cname(name: string): Promise<string[]>;
  a(name: string): Promise<string[]>;
  aaaa(name: string): Promise<string[]>;
}

/** Public resolvers, so a record the customer just set is not hidden behind the cluster's own cache. */
export function publicResolver(servers = ['1.1.1.1', '8.8.8.8']): DnsLookups {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  r.setServers(servers);
  return {
    txt: (n) => r.resolveTxt(n),
    cname: (n) => r.resolveCname(n),
    a: (n) => r.resolve4(n),
    aaaa: (n) => r.resolve6(n),
  };
}

async function safe<T>(p: Promise<T[]>): Promise<T[]> {
  try {
    return await p;
  } catch {
    // ENOTFOUND / ENODATA / timeouts all mean "not there yet" to the customer.
    return [];
  }
}

const norm = (h: string) => h.toLowerCase().replace(/\.$/, '');

/**
 * Check a hostname's records:
 * - txt: `_basefyio-challenge.<host>` holds `basefyio-domain-verification=<token>` (skipped for platform names);
 * - route: `<host>` is a CNAME to the target, or (a flattened record) resolves to exactly addresses the target has.
 */
export async function checkDns(
  dns: DnsLookups,
  input: { hostname: string; token: string; target: string; skipTxt?: boolean },
): Promise<DnsCheck> {
  const problems: string[] = [];

  let txt = true;
  if (!input.skipTxt) {
    const want = verificationRecordValue(input.token);
    const records = await safe(dns.txt(verificationRecordName(input.hostname)));
    txt = records.some((chunks) => chunks.join('').trim() === want);
    if (!txt) problems.push(`TXT record ${verificationRecordName(input.hostname)} with the value ${want} was not found.`);
  }

  const target = norm(input.target);
  const cnames = (await safe(dns.cname(input.hostname))).map(norm);
  let route = cnames.includes(target);
  if (!route) {
    const [hostA, hostAAAA, targetA, targetAAAA] = await Promise.all([
      safe(dns.a(input.hostname)),
      safe(dns.aaaa(input.hostname)),
      safe(dns.a(target)),
      safe(dns.aaaa(target)),
    ]);
    const mine = [...hostA, ...hostAAAA];
    const theirs = new Set([...targetA, ...targetAAAA]);
    route = mine.length > 0 && theirs.size > 0 && mine.every((ip) => theirs.has(ip));
  }
  if (!route) {
    problems.push(
      cnames.length
        ? `${input.hostname} is a CNAME to ${cnames[0]}, not to ${target}.`
        : `${input.hostname} does not point to ${target} yet (CNAME record).`,
    );
  }
  return { txt, route, ...(problems.length ? { detail: problems.join(' ') } : {}) };
}
