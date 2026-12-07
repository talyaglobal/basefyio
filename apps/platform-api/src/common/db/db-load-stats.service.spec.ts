import { DbLoadStatsService, formatSnapshot } from './db-load-stats.service';
import { readDbLoadConfig } from './db-load.config';

function deps() {
  const audit = { buffered: 2, maxBuffered: 10000, added: 0, written: 0, batches: 0, failedBatches: 0, fallbackRows: 0, droppedOverflow: 0, droppedFailed: 0, lastFlushMs: null as number | null, name: 'audit_logs' };
  const cache = { enabled: true, size: 3, hits: 0, negativeHits: 0, misses: 0, coalesced: 0, invalidations: 0, evictions: 0 };
  const writer = { stats: () => ({ ...audit }) };
  const keyCache = { stats: () => ({ ...cache }) };
  const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
  const metrics = { setGauge: jest.fn() };
  const svc = new DbLoadStatsService(prisma as any, writer as any, keyCache as any, metrics as any, readDbLoadConfig({ DB_LOAD_STATS_INTERVAL_MS: '0' }));
  return { svc, audit, cache, prisma, metrics };
}

describe('DbLoadStatsService', () => {
  it('reports per-interval deltas, the hit rate and the pool probe, and publishes gauges', async () => {
    const { svc, audit, cache, metrics } = deps();
    audit.written = 100;
    audit.batches = 2;
    cache.hits = 90;
    cache.misses = 10;
    const first = await svc.snapshot();
    expect(first).toMatchObject({ auditWrittenDelta: 100, auditStatementsDelta: 2, keyLookupsDelta: 100 });
    expect(first.keyCacheHitRate).toBeCloseTo(0.9);
    expect(typeof first.prismaProbeMs).toBe('number');

    audit.written = 160;
    audit.batches = 3;
    cache.hits = 189;
    cache.misses = 11;
    const report = await svc.report();
    expect(report).toMatchObject({ auditWrittenDelta: 60, auditStatementsDelta: 1, keyLookupsDelta: 100 });
    expect(report!.keyCacheHitRate).toBeCloseTo(0.99);
    expect(metrics.setGauge).toHaveBeenCalledWith('basefyio_audit_buffer_rows', expect.any(String), '', 2);
    expect(metrics.setGauge).toHaveBeenCalledWith('basefyio_apikey_cache_lookups', expect.any(String), 'outcome="hit"', 189);
    expect(formatSnapshot(report!)).toMatch(/^db-load: audit buffered=2 written\+=60 stmts\+=1 dropped=0\/0 \| key cache hit=99\.0% lookups\+=100 size=3 \| prisma probe=\d+ms$/);
  });

  it('says when the probe fails and when a feature is off', async () => {
    const svc = new DbLoadStatsService(
      { $queryRaw: jest.fn().mockRejectedValue(new Error('pool timeout')) } as any,
      undefined,
      undefined,
      undefined,
      readDbLoadConfig({ DB_LOAD_STATS_INTERVAL_MS: '0' }),
    );
    const s = await svc.snapshot();
    expect(formatSnapshot(s)).toBe('db-load: audit batching off | key cache off | prisma probe=failed');
  });
});
