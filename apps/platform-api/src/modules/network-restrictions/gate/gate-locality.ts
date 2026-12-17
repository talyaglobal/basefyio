import { readFileSync } from 'fs';
import { request } from 'https';

/**
 * Is PostgreSQL's primary on the same node as this gate? The direct listener's second hop is plain TCP, which
 * is only acceptable while it never leaves the machine. So new direct sessions are refused unless this says yes
 * (fail closed): when the check is not configured, cannot run, or its last answer is older than `maxAgeMs`.
 *
 * The answer comes from the Kubernetes API: the gate's own node name (Downward API, spec.nodeName) against the
 * node of the one running pod that the selector names in PostgreSQL's namespace (CNPG labels the primary
 * `cnpg.io/instanceRole=primary`). It needs `get`/`list` on pods in that namespace for the pod's service
 * account. Nothing on the pod's own network says which node a ClusterIP leads to, so there is no simpler
 * reliable source.
 */

export type Locality = { ok: true } | { ok: false; reason: string };

export interface LocalityCheck {
  current(): Locality;
  /** What gate-status.json reports. */
  describe(): { mode: string; sameNode: boolean | null; reason: string | null; checkedAt: string | null };
  stop(): void;
}

/** The node of the single running, not-terminating pod in a pod list, or why there is none. */
export function primaryNodeFromPods(list: any): { node: string } | { error: string } {
  const items: any[] = Array.isArray(list?.items) ? list.items : [];
  const running = items.filter((p) => p?.status?.phase === 'Running' && !p?.metadata?.deletionTimestamp);
  if (running.length === 0) return { error: 'no running PostgreSQL primary pod matches the selector' };
  if (running.length > 1) return { error: `${running.length} running pods match the selector; expected one primary` };
  const node = running[0]?.spec?.nodeName;
  return typeof node === 'string' && node ? { node } : { error: 'the primary pod has no node yet' };
}

/** `off`: every new direct session is allowed (a single host, tests). Only by explicit setting. */
export function noLocalityCheck(): LocalityCheck {
  return {
    current: () => ({ ok: true }),
    describe: () => ({ mode: 'off', sameNode: null, reason: null, checkedAt: null }),
    stop: () => undefined,
  };
}

/** Always refuses: the check is required but not configured. */
export function refusingLocalityCheck(reason: string): LocalityCheck {
  return {
    current: () => ({ ok: false, reason }),
    describe: () => ({ mode: 'kubernetes', sameNode: null, reason, checkedAt: null }),
    stop: () => undefined,
  };
}

export interface KubernetesLocalityOptions {
  nodeName: string;
  /** Returns the pod list JSON (in-cluster API by default; injected in tests). */
  fetchPods: () => Promise<any>;
  intervalMs?: number;
  maxAgeMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

export function kubernetesLocalityCheck(opts: KubernetesLocalityOptions): LocalityCheck & { refresh(): Promise<void> } {
  const interval = opts.intervalMs ?? 30_000;
  const maxAge = opts.maxAgeMs ?? 90_000;
  const now = opts.now ?? Date.now;
  let last: { at: number; result: Locality } | null = null;
  let lastLogged = '';

  async function refresh(): Promise<void> {
    let result: Locality;
    try {
      const r = primaryNodeFromPods(await opts.fetchPods());
      if ('error' in r) result = { ok: false, reason: r.error };
      else if (r.node !== opts.nodeName) result = { ok: false, reason: `PostgreSQL's primary runs on node ${r.node}, the gate on ${opts.nodeName}` };
      else result = { ok: true };
    } catch (err: any) {
      result = { ok: false, reason: `the node check failed: ${err?.message ?? err}` };
    }
    last = { at: now(), result };
    const line = result.ok ? 'same node' : result.reason;
    if (line !== lastLogged) {
      lastLogged = line;
      opts.log?.(`pg-gate: direct node check: ${line}`);
    }
  }

  const timer = setInterval(() => void refresh(), interval);
  timer.unref?.();
  void refresh();

  const current = (): Locality => {
    if (!last) return { ok: false, reason: 'the node check has not answered yet' };
    if (now() - last.at > maxAge) return { ok: false, reason: 'the node check is stale' };
    return last.result;
  };
  return {
    refresh,
    current,
    describe: () => {
      const c = current();
      return {
        mode: 'kubernetes',
        sameNode: last ? last.result.ok : null,
        reason: c.ok ? null : c.reason,
        checkedAt: last ? new Date(last.at).toISOString() : null,
      };
    },
    stop: () => clearInterval(timer),
  };
}

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';

/** The pod list from the in-cluster API with the pod's service account token. */
export function inClusterPodFetcher(namespace: string, selector: string, timeoutMs = 5_000): () => Promise<any> {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = Number(process.env.KUBERNETES_SERVICE_PORT || 443);
  return () =>
    new Promise((resolve, reject) => {
      if (!host) return reject(new Error('not running in Kubernetes (KUBERNETES_SERVICE_HOST unset)'));
      let token: string;
      let ca: Buffer;
      try {
        // Read per call: the kubelet rotates the projected token.
        token = readFileSync(`${SA_DIR}/token`, 'utf8').trim();
        ca = readFileSync(`${SA_DIR}/ca.crt`);
      } catch (err: any) {
        return reject(new Error(`no service account token (${err?.code ?? err?.message})`));
      }
      const path = `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods?labelSelector=${encodeURIComponent(selector)}`;
      const req = request({ host, port, path, method: 'GET', ca, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`Kubernetes API answered ${res.statusCode}`));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('Kubernetes API answer is not JSON'));
          }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Kubernetes API timeout')));
      req.on('error', reject);
      req.end();
    });
}
