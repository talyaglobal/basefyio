import { KubeApiError } from '../../projects/pitr-cluster/kube-client';
import { ComputeKind, ComputeKubeClient } from './compute-kube-client';
import { HIBERNATION_ANNOTATION, LABEL_PROJECT } from './cnpg-cluster';

/**
 * In-memory Kubernetes for the compute specs. It stores what it is given and plays a small part
 * of the CNPG operator: a cluster turns healthy after `readyAfterPolls` reads (or never, with
 * `neverReady`), a hibernation annotation turns it hibernated, and deleting a cluster removes
 * the volumes it owns, as the reclaim-Delete storage class does.
 */
export class FakeComputeKubeClient implements ComputeKubeClient {
  readonly objects = new Map<string, any>();
  readonly calls: Array<{ op: string; kind: ComputeKind; name?: string; body?: any }> = [];
  readyAfterPolls = 1;
  neverReady = false;
  /** Make the next create of this kind fail with this error. */
  failNextCreate: Partial<Record<ComputeKind, Error>> = {};
  private polls = new Map<string, number>();

  private key(kind: ComputeKind, ns: string, name: string) {
    return `${kind}/${ns}/${name}`;
  }

  async get(kind: ComputeKind, ns: string, name: string) {
    this.calls.push({ op: 'get', kind, name });
    const obj = this.objects.get(this.key(kind, ns, name));
    if (!obj) return null;
    if (kind === 'clusters') this.advance(obj);
    return structuredClone(obj);
  }

  async create(kind: ComputeKind, ns: string, body: any) {
    this.calls.push({ op: 'create', kind, name: body?.metadata?.name, body });
    const err = this.failNextCreate[kind];
    if (err) {
      delete this.failNextCreate[kind];
      throw err;
    }
    const name = body.metadata.name;
    const k = this.key(kind, ns, name);
    if (this.objects.has(k)) throw new KubeApiError(409, 'AlreadyExists', `${kind} "${name}" already exists`);
    const obj = structuredClone(body);
    obj.metadata = { ...obj.metadata, namespace: ns, creationTimestamp: new Date().toISOString() };
    if (kind === 'secrets' && obj.stringData) {
      obj.data = Object.fromEntries(
        Object.entries(obj.stringData).map(([key, v]) => [key, Buffer.from(String(v)).toString('base64')]),
      );
      delete obj.stringData;
    }
    if (kind === 'clusters') {
      obj.status = { phase: 'Setting up primary', readyInstances: 0 };
      this.objects.set(this.key('persistentvolumeclaims', ns, `${name}-1`), {
        metadata: { name: `${name}-1`, namespace: ns, labels: { 'cnpg.io/cluster': name } },
        spec: { resources: { requests: { storage: obj.spec?.storage?.size } } },
      });
    }
    this.objects.set(k, obj);
    return structuredClone(obj);
  }

  async patch(kind: ComputeKind, ns: string, name: string, patch: any) {
    this.calls.push({ op: 'patch', kind, name, body: patch });
    const k = this.key(kind, ns, name);
    const obj = this.objects.get(k);
    if (!obj) throw new KubeApiError(404, 'NotFound', `${kind} "${name}" not found`);
    mergePatch(obj, patch);
    if (kind === 'clusters') {
      // A change restarts the instance: not ready until the operator has rolled it.
      obj.status = { ...obj.status, phase: 'Upgrading cluster', readyInstances: 0 };
      this.polls.set(k, 0);
    }
    return structuredClone(obj);
  }

  async delete(kind: ComputeKind, ns: string, name: string) {
    this.calls.push({ op: 'delete', kind, name });
    const existed = this.objects.delete(this.key(kind, ns, name));
    if (existed && kind === 'clusters') {
      for (const [k, v] of this.objects) {
        const owned = k.startsWith(`persistentvolumeclaims/${ns}/`) || k.startsWith(`pods/${ns}/`);
        if (owned && v.metadata?.labels?.['cnpg.io/cluster'] === name) {
          this.objects.delete(k);
        }
      }
    }
    return existed;
  }

  async list(kind: ComputeKind, ns: string, labelSelector?: string) {
    this.calls.push({ op: 'list', kind });
    const want = (labelSelector ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => pair.split('='));
    return [...this.objects.entries()]
      .filter(([k]) => k.startsWith(`${kind}/${ns}/`))
      .map(([, v]) => v)
      .filter((v) => want.every(([lk, lv]) => v.metadata?.labels?.[lk] === lv))
      .map((v) => structuredClone(v));
  }

  /** Test helpers. */
  cluster(name: string, ns = 'basefyio-compute') {
    return this.objects.get(this.key('clusters', ns, name));
  }

  /** Put a cluster in as if it had been created `ageMs` ago, healthy, for the reaper specs. */
  seedCluster(name: string, projectId: string, ageMs: number, ns = 'basefyio-compute') {
    this.objects.set(this.key('clusters', ns, name), {
      metadata: {
        name,
        namespace: ns,
        creationTimestamp: new Date(Date.now() - ageMs).toISOString(),
        labels: { 'basefyio.com/managed-by': 'compute-worker', [LABEL_PROJECT]: projectId },
      },
      spec: {},
      status: { phase: 'Cluster in healthy state', readyInstances: 1 },
    });
  }

  private advance(obj: any) {
    const k = this.key('clusters', obj.metadata.namespace, obj.metadata.name);
    const hibernating = obj.metadata?.annotations?.[HIBERNATION_ANNOTATION] === 'on';
    if (hibernating) {
      obj.status = {
        phase: 'Cluster in healthy state',
        readyInstances: 0,
        conditions: [{ type: HIBERNATION_ANNOTATION, status: 'True' }],
      };
      return;
    }
    if (this.neverReady) return;
    const n = (this.polls.get(k) ?? 0) + 1;
    this.polls.set(k, n);
    if (n >= this.readyAfterPolls) {
      obj.status = { phase: 'Cluster in healthy state', readyInstances: 1, conditions: [] };
      // The operator rolled the instance pod with the cluster's current resources.
      const ns = obj.metadata.namespace;
      this.objects.set(this.key('pods', ns, `${obj.metadata.name}-1`), {
        metadata: { name: `${obj.metadata.name}-1`, namespace: ns, labels: { 'cnpg.io/cluster': obj.metadata.name } },
        spec: { containers: [{ name: 'postgres', resources: structuredClone(obj.spec?.resources ?? {}) }] },
        status: { conditions: [{ type: 'Ready', status: 'True' }] },
      });
    }
  }
}

function mergePatch(target: any, patch: any) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete target[k];
    else if (typeof v === 'object' && !Array.isArray(v)) {
      if (typeof target[k] !== 'object' || target[k] === null || Array.isArray(target[k])) target[k] = {};
      mergePatch(target[k], v);
    } else target[k] = v;
  }
}
