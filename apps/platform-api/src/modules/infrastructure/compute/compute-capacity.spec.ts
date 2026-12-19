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
    expect(usage).toEqual({ cpuMillis: 500, memoryMb: 1024, volumes: 2 });
  });

  it('counts a provision in flight once, and not again once its row exists', () => {
    const inFlight = measureComputeUsage([], [job({ clusterName: 'p-cccccccccccc', payload: { tier: 'medium' }, status: 'running' })]);
    expect(inFlight).toEqual({ cpuMillis: 1000, memoryMb: 2048, volumes: 1 });
    const recorded = measureComputeUsage(
      [row('cccccccccccc', 1000, 2048)],
      [job({ clusterName: 'p-cccccccccccc', payload: { tier: 'medium' }, status: 'running' })],
    );
    expect(recorded).toEqual({ cpuMillis: 1000, memoryMb: 2048, volumes: 1 });
  });

  it('a retained purged instance holds a volume until a later purge removes it', () => {
    const retained = job({ kind: 'delete', clusterName: 'p-dddddddddddd', status: 'succeeded', payload: { purge: true }, result: { retained: true } });
    expect(measureComputeUsage([], [retained]).volumes).toBe(1);
    const removed = job({ kind: 'delete', clusterName: 'p-dddddddddddd', status: 'succeeded', payload: { purge: true }, result: { retained: false } });
    expect(measureComputeUsage([], [retained, removed]).volumes).toBe(0);
    // A refused-create delete (no purge) never counts.
    expect(measureComputeUsage([], [job({ kind: 'delete', status: 'succeeded', result: {} })]).volumes).toBe(0);
  });

  it('marks the sizes that do not fit: CPU, memory and volumes each', () => {
    const budget = { cpuMillis: 2000, memoryMb: 4096, volumes: 6 };
    expect(fullComputeTiers({ cpuMillis: 1500, memoryMb: 1024, volumes: 2 }, budget)).toEqual(['medium', 'large', 'xl']);
    expect(fullComputeTiers({ cpuMillis: 0, memoryMb: 3584, volumes: 2 }, budget)).toEqual(['small', 'medium', 'large', 'xl']);
    expect(fullComputeTiers({ cpuMillis: 0, memoryMb: 0, volumes: 6 }, budget)).toEqual(['micro', 'small', 'medium', 'large', 'xl']);
  });
});
