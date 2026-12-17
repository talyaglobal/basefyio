import { kubernetesLocalityCheck, noLocalityCheck, primaryNodeFromPods, refusingLocalityCheck } from './gate-locality';

const pod = (node: string, phase = 'Running', deleting = false) => ({
  metadata: deleting ? { deletionTimestamp: '2026-12-17T00:00:00Z' } : {},
  spec: { nodeName: node },
  status: { phase },
});

describe('primaryNodeFromPods', () => {
  it('finds the one running primary', () => {
    expect(primaryNodeFromPods({ items: [pod('n1'), pod('n2', 'Pending'), pod('n3', 'Running', true)] })).toEqual({ node: 'n1' });
  });
  it('refuses none, several, or garbage', () => {
    expect(primaryNodeFromPods({ items: [] })).toHaveProperty('error');
    expect(primaryNodeFromPods({ items: [pod('n1'), pod('n2')] })).toHaveProperty('error');
    expect(primaryNodeFromPods(null)).toHaveProperty('error');
    expect(primaryNodeFromPods({ items: [{ status: { phase: 'Running' }, spec: {} }] })).toHaveProperty('error');
  });
});

describe('node checks', () => {
  it('off allows, unconfigured refuses', () => {
    expect(noLocalityCheck().current()).toEqual({ ok: true });
    expect(refusingLocalityCheck('not configured').current()).toEqual({ ok: false, reason: 'not configured' });
  });

  it('kubernetes: same node allows; another node, an error, no answer yet and a stale answer refuse', async () => {
    let t = 1_000_000;
    let answer: any = { items: [pod('node-a')] };
    const check = kubernetesLocalityCheck({
      nodeName: 'node-a',
      fetchPods: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
      intervalMs: 3_600_000,
      maxAgeMs: 90_000,
      now: () => t,
    });
    try {
      await check.refresh();
      expect(check.current()).toEqual({ ok: true });
      expect(check.describe()).toMatchObject({ mode: 'kubernetes', sameNode: true, reason: null });

      answer = { items: [pod('node-b')] };
      await check.refresh();
      expect(check.current()).toMatchObject({ ok: false, reason: expect.stringContaining('node-b') });
      expect(check.describe().sameNode).toBe(false);

      answer = new Error('403 Forbidden');
      await check.refresh();
      expect(check.current()).toMatchObject({ ok: false, reason: expect.stringContaining('403') });

      answer = { items: [pod('node-a')] };
      await check.refresh();
      t += 91_000;
      expect(check.current()).toEqual({ ok: false, reason: 'the node check is stale' });
    } finally {
      check.stop();
    }
  });
});
