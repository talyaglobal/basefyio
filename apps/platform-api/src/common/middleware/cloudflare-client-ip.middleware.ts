import { isIP } from 'net';
import type { NextFunction, Request, Response } from 'express';
import { ipInCidr } from '../../modules/network-restrictions/cidr';

/** Cloudflare's published edge ranges (https://www.cloudflare.com/ips/, read 2026-12-23). */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];

/**
 * A host behind Cloudflare reaches us from a Cloudflare edge address, so `req.ip` would be the same few
 * addresses for every visitor: they would share the per-IP limits of sign-in and sign-up, and the human
 * check would be asked about the wrong visitor. Cloudflare names the visitor in `CF-Connecting-IP`.
 *
 * The header is believed only when the address our own ingress saw is Cloudflare's; anyone else can write it.
 * Runs before everything that reads `req.ip`.
 */
export function cloudflareClientIp(req: Request, _res: Response, next: NextFunction): void {
  const named = req.headers['cf-connecting-ip'];
  if (typeof named === 'string') {
    const visitor = named.trim();
    const edge = req.ip;
    if (edge && isIP(visitor) && CLOUDFLARE_RANGES.some((range) => ipInCidr(edge, range))) {
      req.headers['x-forwarded-for'] = visitor;
    }
  }
  next();
}
