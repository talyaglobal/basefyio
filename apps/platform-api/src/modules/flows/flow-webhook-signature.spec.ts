import { createHmac } from 'crypto';
import {
  computeV1Signature,
  parseSignatureHeader,
  signWebhook,
  verifyTimestampedSignature,
  webhookToleranceSeconds,
} from './flow-webhook-signature';

const SECRET = 'whsec-test';
const BODY = Buffer.from('{"orderId":42}');
const NOW = 1_765_000_000;

describe('timestamped webhook signatures (#316)', () => {
  it('signs "<t>.<body>" with HMAC-SHA256, as the docs show', () => {
    const expected = createHmac('sha256', SECRET).update(`${NOW}.{"orderId":42}`).digest('hex');
    expect(computeV1Signature(SECRET, NOW, BODY)).toBe(expected);
    expect(signWebhook(SECRET, BODY, NOW)).toBe(`t=${NOW},v1=${expected}`);
  });

  it('accepts a fresh, matching signature', () => {
    expect(verifyTimestampedSignature(SECRET, BODY, signWebhook(SECRET, BODY, NOW), NOW + 10)).toMatchObject({ ok: true });
  });

  it('refuses a timestamp outside the tolerance window, in either direction', () => {
    expect(verifyTimestampedSignature(SECRET, BODY, signWebhook(SECRET, BODY, NOW), NOW + 301)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyTimestampedSignature(SECRET, BODY, signWebhook(SECRET, BODY, NOW + 400), NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyTimestampedSignature(SECRET, BODY, signWebhook(SECRET, BODY, NOW), NOW + 600, 900)).toMatchObject({ ok: true });
  });

  it('refuses a changed body, a changed timestamp, a wrong secret', () => {
    const header = signWebhook(SECRET, BODY, NOW);
    expect(verifyTimestampedSignature(SECRET, Buffer.from('{"orderId":43}'), header, NOW)).toEqual({ ok: false, reason: 'mismatch' });
    const moved = header.replace(`t=${NOW}`, `t=${NOW + 1}`);
    expect(verifyTimestampedSignature(SECRET, BODY, moved, NOW)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyTimestampedSignature('other', BODY, header, NOW)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('accepts any of several v1 values (secret rotation) and ignores unknown schemes', () => {
    const good = computeV1Signature(SECRET, NOW, BODY);
    const header = `t=${NOW},v0=abc,v1=${'0'.repeat(64)},v1=${good}`;
    expect(verifyTimestampedSignature(SECRET, BODY, header, NOW)).toMatchObject({ ok: true, signature: good });
  });

  it('refuses malformed headers', () => {
    for (const h of [undefined, '', 'sha256=abc', `t=abc,v1=${'a'.repeat(64)}`, `v1=${'a'.repeat(64)}`, `t=${NOW}`, `t=${NOW},v1=xyz`]) {
      expect(verifyTimestampedSignature(SECRET, BODY, h, NOW)).toEqual({ ok: false, reason: 'malformed' });
    }
    expect(parseSignatureHeader(` t=${NOW} , v1=${'A'.repeat(64)} `)).toEqual({ timestamp: NOW, signatures: ['a'.repeat(64)] });
  });

  it('the tolerance comes from FLOW_WEBHOOK_TOLERANCE_SECONDS within 30..3600, else 300', () => {
    expect(webhookToleranceSeconds({})).toBe(300);
    expect(webhookToleranceSeconds({ FLOW_WEBHOOK_TOLERANCE_SECONDS: '600' })).toBe(600);
    expect(webhookToleranceSeconds({ FLOW_WEBHOOK_TOLERANCE_SECONDS: '5' })).toBe(300);
  });
});

describe('FlowsService.triggerViaWebhook (#316)', () => {
  jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { FlowsService } = require('./flows.service');

  function build(seen = new Set<string>()) {
    const flow = { id: 'f1', projectId: 'p1', enabled: true, trigger: { type: 'webhook' }, webhookSecret: SECRET };
    const svc: any = Object.create(FlowsService.prototype);
    svc.logger = { warn: jest.fn(), log: jest.fn() };
    svc.prisma = { project: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) }, flow: { findUnique: jest.fn().mockResolvedValue(flow) } };
    svc.entitlement = { assertCan: jest.fn().mockResolvedValue(undefined) };
    svc.enqueue = jest.fn().mockResolvedValue({ runId: 'r1', status: 'queued' });
    svc.redis = {
      getDurableClient: () => ({
        set: jest.fn(async (key: string) => {
          if (seen.has(key)) return null;
          seen.add(key);
          return 'OK';
        }),
      }),
    };
    return svc;
  }

  it('runs once for a fresh timestamped request and refuses the same request again', async () => {
    const svc = build();
    const header = signWebhook(SECRET, BODY);
    await expect(svc.triggerViaWebhook('f1', BODY, { timestamped: header }, {})).resolves.toMatchObject({ runId: 'r1' });
    await expect(svc.triggerViaWebhook('f1', BODY, { timestamped: header }, {})).rejects.toThrow(/replay/);
    expect(svc.enqueue).toHaveBeenCalledTimes(1);
  });

  it('refuses an old timestamp even with a correct signature', async () => {
    const svc = build();
    const old = signWebhook(SECRET, BODY, Math.floor(Date.now() / 1000) - 3600);
    await expect(svc.triggerViaWebhook('f1', BODY, { timestamped: old }, {})).rejects.toThrow(/tolerance window/);
  });

  it('still accepts the deprecated body-only header', async () => {
    const svc = build();
    const legacy = 'sha256=' + createHmac('sha256', SECRET).update(BODY).digest('hex');
    await expect(svc.triggerViaWebhook('f1', BODY, { legacy }, {})).resolves.toMatchObject({ runId: 'r1' });
    await expect(svc.triggerViaWebhook('f1', BODY, legacy, {})).resolves.toMatchObject({ runId: 'r1' });
  });

  it('checks only the new header when both are sent', async () => {
    const svc = build();
    const legacy = 'sha256=' + createHmac('sha256', SECRET).update(BODY).digest('hex');
    await expect(
      svc.triggerViaWebhook('f1', BODY, { legacy, timestamped: signWebhook('wrong', BODY) }, {}),
    ).rejects.toThrow('Invalid webhook signature');
  });

  it('lets the request through when the replay cache is down (the window still applies)', async () => {
    const svc = build();
    svc.redis = { getDurableClient: () => ({ set: jest.fn().mockRejectedValue(new Error('down')) }) };
    await expect(svc.triggerViaWebhook('f1', BODY, { timestamped: signWebhook(SECRET, BODY) }, {})).resolves.toMatchObject({
      runId: 'r1',
    });
  });
});
