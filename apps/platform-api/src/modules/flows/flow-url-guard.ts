import { BadRequestException } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { isPublicAddress } from '../../common/net/public-address';
import { coded } from '../../common/errors/coded';

/**
 * SSRF guard for the Flows `http.request` action.
 *
 * A flow runs inside the platform network, so a URL a customer supplies is a
 * request we make on their behalf from a position they do not have. The whole
 * job of this guard is to keep that request pointed at the public internet.
 *
 * It used to compare the hostname against a list of strings. That missed three
 * things, each of which reaches the internal network on its own:
 *
 *  - a bare container name. `http://postgres:5432` has no dot, matches no
 *    pattern in a denylist, and Docker's DNS resolves it. Every service in our
 *    own compose file was reachable this way.
 *  - a public hostname that resolves to a private address. Nothing stops an
 *    attacker pointing their own domain at 10.0.0.1; the string looks fine.
 *  - an address written another way. 2130706433, 0x7f000001 and [::ffff:127.0.0.1]
 *    are all loopback, and none of them start with "127.".
 *
 * So the check is on the ADDRESS now, not the text: resolve the host and refuse
 * if any answer is loopback, link-local, private, unique-local or otherwise not
 * a public unicast address. A hostname with no dot is refused outright, since
 * that is what a container name looks like and a public host always has one.
 *
 * The address that passed the check is the one the request connects to:
 * resolveSafeUrl returns it and pinnedLookup hands it to the HTTP client as its
 * DNS lookup, so the name is not resolved a second time between the check and
 * the connection. The URL's host still goes out as the Host header and as the
 * TLS server name, so certificates are checked against the name as usual.
 */
export async function assertSafeUrl(url: string): Promise<void> {
  await resolveSafeUrl(url);
}

export interface SafeAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Validate a URL and return the address the request must connect to. Every
 * address the name resolves to has to be public; the first one is returned.
 */
export async function resolveSafeUrl(url: string): Promise<SafeAddress> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BadRequestException(coded('FLOW_URL_INVALID', 'invalid url'));
  }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new BadRequestException(coded('FLOW_URL_NOT_HTTP', 'only http(s) urls are allowed'));
  }

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new BadRequestException(coded('FLOW_URL_HOST_NOT_ALLOWED', 'url host is not allowed'));
  }

  // A public host is always qualified. A single label is a container, a search
  // domain, or something else only reachable from inside.
  if (!isIP(host) && !host.includes('.')) {
    throw new BadRequestException(coded('FLOW_URL_HOST_NOT_ALLOWED', 'url host is not allowed'));
  }

  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolveAll(host);

  if (!addresses.length) {
    throw new BadRequestException(coded('FLOW_URL_HOST_NOT_RESOLVED', 'url host could not be resolved'));
  }

  for (const a of addresses) {
    if (!isPublicAddress(a.address)) {
      throw new BadRequestException(coded('FLOW_URL_HOST_NOT_ALLOWED', 'url host is not allowed'));
    }
  }
  const first = addresses[0];
  return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 };
}

type LookupCallback = (
  err: Error | null,
  address: string | Array<{ address: string; family: 4 | 6 }>,
  family?: 4 | 6,
) => void;

/**
 * A DNS lookup for the HTTP client that answers every name with the address
 * that was already validated, so the connection cannot go anywhere else.
 */
export function pinnedLookup(pinned: SafeAddress) {
  return (_hostname: string, options: unknown, callback?: LookupCallback): void => {
    const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
    if (all) cb(null, [{ address: pinned.address, family: pinned.family }]);
    else cb(null, pinned.address, pinned.family);
  };
}

async function resolveAll(host: string): Promise<Array<{ address: string; family: number }>> {
  try {
    return await lookup(host, { all: true });
  } catch {
    // A name that does not resolve cannot be fetched either; refusing here
    // gives the caller a clearer error than a timeout would.
    throw new BadRequestException(coded('FLOW_URL_HOST_NOT_RESOLVED', 'url host could not be resolved'));
  }
}

export { isPublicAddress };
