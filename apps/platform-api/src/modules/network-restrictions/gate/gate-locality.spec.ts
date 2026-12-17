import { kubernetesLocalityCheck, kubernetesPeers, noLocalityCheck, peersFromPods, primaryNodeFromPods, refusingLocalityCheck } from './gate-locality';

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

describe('peers on PostgreSQL\'s node (blocker B)', () => {
  const api = (name: string, node: string, ip: string | null, over: any = {}) => ({
    metadata: { name, ...(over.deleting ? { deletionTimestamp: '2026-12-17T00:00:00Z' } : {}) },
    spec: { nodeName: node },
    status: {
      phase: over.phase ?? 'Running',
      podIP: ip ?? undefined,
      conditions: [{ type: 'Ready', status: over.ready === false ? 'False' : 'True' }],
    },
  });

  it('lists the ready, running api pods on the primary\'s node, never this pod', () => {
    const list = {
      items: [
        api('api-1', 'node-a', '10.0.0.1'),
        api('api-2', 'node-a', '10.0.0.2'),
        api('api-3', 'node-b', '10.0.0.3'),
        api('api-4', 'node-a', '10.0.0.4', { ready: false }),
        api('api-5', 'node-a', '10.0.0.5', { deleting: true }),
        api('api-6', 'node-a', null),
        api('api-7', 'node-a', '10.0.0.7', { phase: 'Pending' }),
      ],
    };
    expect(peersFromPods(list, { primaryNode: 'node-a', selfName: 'api-1' })).toEqual(['10.0.0.2']);
    expect(peersFromPods(list, { primaryNode: 'node-c', selfName: 'api-1' })).toEqual([]);
    expect(peersFromPods(null, { primaryNode: 'node-a', selfName: 'x' })).toEqual([]);
  });

  it('follows the primary and forgets peers when the answer is stale or the primary unknown', async () => {
    let t = 1_000_000;
    let primary: string | null = 'node-a';
    let fail = false;
    const peers = kubernetesPeers({
      selfName: 'api-1',
      primaryNode: () => primary,
      fetchPods: async () => {
        if (fail) throw new Error('403');
        return { items: [api('api-1', 'node-b', '10.0.0.1'), api('api-2', 'node-a', '10.0.0.2'), api('api-3', 'node-b', '10.0.0.3')] };
      },
      intervalMs: 3_600_000,
      maxAgeMs: 90_000,
      now: () => t,
    });
    try {
      expect(peers.current()).toEqual([]);
      await peers.refresh();
      expect(peers.current()).toEqual(['10.0.0.2']);
      primary = 'node-b';
      expect(peers.current()).toEqual(['10.0.0.3']);
      primary = null;
      expect(peers.current()).toEqual([]);
      primary = 'node-a';
      fail = true;
      await peers.refresh();
      expect(peers.current()).toEqual(['10.0.0.2']);
      t += 91_000;
      expect(peers.current()).toEqual([]);
    } finally {
      peers.stop();
    }
  });

  it('the locality check reports the primary\'s node', async () => {
    const check = kubernetesLocalityCheck({ nodeName: 'node-b', fetchPods: async () => ({ items: [pod('node-a')] }), intervalMs: 3_600_000 });
    try {
      await check.refresh();
      expect(check.primaryNode()).toBe('node-a');
      expect(check.current().ok).toBe(false);
    } finally {
      check.stop();
    }
  });
});
