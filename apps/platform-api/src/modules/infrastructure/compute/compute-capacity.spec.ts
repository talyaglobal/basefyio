import { CapacityInfraRow, CapacityJobRow, fullComputeTiers, measureComputeUsage } from './compute-capacity';
import { computeSettings } from './compute-settings';

const host = (hex: string) => `p-${hex}-rw.basefyio-compute.svc`;
const row = (hex: string, cpu: number, mem: number, status = 'ACTIVE'): CapacityInfraRow => ({
  pgContainerName: `p-${hex}`,
  pgContainerHost: host(hex),
  pgCpuMillis: cpu,
  pgMemoryMb: mem,
  status,
});
let t = 0;
const job = (j: Partial<CapacityJobRow>): CapacityJobRow => ({
  kind: 'provision',
  clusterName: 'p-x',
  status: 'queued',
  payload: {},
  result: null,
  createdAt: new Date(1_000_000 + t++ * 1000),
  ...j,
});

describe('compute capacity', () => {
  it('defaults to the canary quota: 2000m, 4096 MiB, 6 volumes', () => {
    expect(computeSettings({}).budget).toEqual({ cpuMillis: 2000, memoryMb: 4096, volumes: 6 });
    expect(computeSettings({ COMPUTE_BUDGET_CPU_MILLIS: '6800', COMPUTE_BUDGET_MEMORY_MB: '13700', COMPUTE_BUDGET_VOLUMES: '15' }).budget).toEqual({
      cpuMillis: 6800,
      memoryMb: 13700,
      volumes: 15,
    });
  });

  it('an empty pool fits every size up to the budget (Large fits 2 CPU / 4 GiB exactly, XL does not)', () => {
    expect(fullComputeTiers(measureComputeUsage([], []), computeSettings({}).budget)).toEqual(['xl']);
  });

  it('counts active instances in full, hibernated ones by their volume, and ignores Docker and shared hosts', () => {
    const usage = measureComputeUsage(
      [
        row('aaaaaaaaaaaa', 500, 1024),
        row('bbbbbbbbbbbb', 1000, 2048, 'STOPPED'),
        { pgContainerName: 'bf-pg-x', pgContainerHost: 'bf-pg-x', pgCpuMillis: 4000, pgMemoryMb: 8192, status: 'ACTIVE' },
      ],
      [],
    );
    expect(usage).toEqual({ cpuMillis: 500, memoryMb: 1024, volumes: 2, retainedVolumes: 0 });
  });

  it('counts a provision in flight once, and not again once its row exists', () => {
    const inFlight = measureComputeUsage([], [job({ clusterName: 'p-cccccccccccc', payload: { tier: 'medium' }, status: 'running' })]);
    expect(inFlight).toEqual({ cpuMillis: 1000, memoryMb: 2048, volumes: 1, retainedVolumes: 0 });
    const recorded = measureComputeUsage(
      [row('cccccccccccc', 1000, 2048)],
      [job({ clusterName: 'p-cccccccccccc', payload: { tier: 'medium' }, status: 'running' })],
    );
    expect(recorded).toEqual({ cpuMillis: 1000, memoryMb: 2048, volumes: 1, retainedVolumes: 0 });
  });

  it('retained instances (purged or reaped) are counted apart, and freed once the worker records them gone', () => {
    const purged = job({ kind: 'delete', clusterName: 'p-dddddddddddd', status: 'succeeded', payload: { purge: true }, result: { retained: true } });
    const reaped = job({ kind: 'delete', clusterName: 'p-eeeeeeeeeeee', status: 'succeeded', payload: { reaped: true }, result: { retained: true } });
    expect(measureComputeUsage([], [purged, reaped])).toEqual({ cpuMillis: 0, memoryMb: 0, volumes: 0, retainedVolumes: 2 });
    // An operator removed p-dddddddddddd; the worker saw it gone and recorded the release.
    const released = job({ kind: 'delete', clusterName: 'p-dddddddddddd', status: 'succeeded', payload: { released: true }, result: { retained: false } });
    expect(measureComputeUsage([], [purged, reaped, released]).retainedVolumes).toBe(1);
    // A refused-create delete with no retained answer never counts.
    expect(measureComputeUsage([], [job({ kind: 'delete', status: 'succeeded', result: {} })]).retainedVolumes).toBe(0);
  });

  it('a release written in the same millisecond as its retain still frees the volume', () => {
    const at = new Date(5_000_000);
    const retained = job({ kind: 'delete', clusterName: 'p-ffffffffffff', status: 'succeeded', result: { retained: true }, createdAt: at });
    const released = job({ kind: 'delete', clusterName: 'p-ffffffffffff', status: 'succeeded', result: { retained: false }, createdAt: at });
    expect(measureComputeUsage([], [released, retained]).retainedVolumes).toBe(0);
    expect(measureComputeUsage([], [retained, released]).retainedVolumes).toBe(0);
  });

  it('retained volumes take budget room like live ones', () => {
    expect(fullComputeTiers({ cpuMillis: 0, memoryMb: 0, volumes: 1, retainedVolumes: 5 }, { cpuMillis: 2000, memoryMb: 4096, volumes: 6 })).toEqual([
      'micro', 'small', 'medium', 'large', 'xl',
    ]);
  });

  it('marks the sizes that do not fit: CPU, memory and volumes each', () => {
    const budget = { cpuMillis: 2000, memoryMb: 4096, volumes: 6 };
    expect(fullComputeTiers({ cpuMillis: 1500, memoryMb: 1024, volumes: 2, retainedVolumes: 0 }, budget)).toEqual(['medium', 'large', 'xl']);
    expect(fullComputeTiers({ cpuMillis: 0, memoryMb: 3584, volumes: 2, retainedVolumes: 0 }, budget)).toEqual(['small', 'medium', 'large', 'xl']);
    expect(fullComputeTiers({ cpuMillis: 0, memoryMb: 0, volumes: 6, retainedVolumes: 0 }, budget)).toEqual(['micro', 'small', 'medium', 'large', 'xl']);
  });
});
