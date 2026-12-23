import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { parseCidr } from '../../modules/network-restrictions/cidr';
import { CLOUDFLARE_RANGES, cloudflareClientIp } from './cloudflare-client-ip.middleware';

describe('cloudflareClientIp', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(cloudflareClientIp);
    app.get('/', (req, res) => { res.send(req.ip); });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  const seen = async (headers: Record<string, string>) => (await fetch(url, { headers })).text();

  it('uses the visitor Cloudflare names when the request came from Cloudflare', async () => {
    expect(await seen({ 'x-forwarded-for': '104.23.126.88', 'cf-connecting-ip': '203.0.113.7' })).toBe('203.0.113.7');
    expect(await seen({ 'x-forwarded-for': '2a06:98c1:3120::3', 'cf-connecting-ip': '2001:db8::5' })).toBe('2001:db8::5');
  });

  it('two visitors behind one edge address stay two visitors', async () => {
    const a = await seen({ 'x-forwarded-for': '104.23.126.88', 'cf-connecting-ip': '203.0.113.7' });
    const b = await seen({ 'x-forwarded-for': '104.23.126.88', 'cf-connecting-ip': '203.0.113.8' });
    expect(a).not.toBe(b);
  });

  it('does not believe the header from anyone else', async () => {
    expect(await seen({ 'x-forwarded-for': '198.51.100.4', 'cf-connecting-ip': '203.0.113.7' })).toBe('198.51.100.4');
    // A caller may put a Cloudflare address in the hops it writes; only the last one is ours.
    expect(await seen({ 'x-forwarded-for': '104.23.126.88, 198.51.100.4', 'cf-connecting-ip': '203.0.113.7' })).toBe('198.51.100.4');
    // No ingress in front: the peer is not Cloudflare either.
    expect(await seen({ 'cf-connecting-ip': '203.0.113.7' })).toMatch(/127\.0\.0\.1$/);
  });

  it('ignores a value that is not one address', async () => {
    for (const bad of ['', 'x', '203.0.113.7, 1.2.3.4', '203.0.113.7/32']) {
      expect(await seen({ 'x-forwarded-for': '104.23.126.88', 'cf-connecting-ip': bad })).toBe('104.23.126.88');
    }
  });

  it('every listed range is a valid range', () => {
    for (const range of CLOUDFLARE_RANGES) expect(parseCidr(range)).toEqual({ ok: true, cidr: range });
  });
});
