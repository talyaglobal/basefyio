import { readFileSync } from 'fs';
import { request as httpsRequest } from 'https';

/**
 * The smallest Kubernetes API client the restore driver needs: JSON over
 * HTTPS to the API server with the pod's service account token. No client
 * library is a dependency of platform-api, and the driver only creates, reads,
 * lists and deletes Jobs in one namespace.
 *
 * The token is re-read on every request: projected service account tokens
 * are rotated by the kubelet (about hourly), so a token read at boot expires.
 */
export const SERVICE_ACCOUNT_DIR =
  process.env.PITR_KUBE_SERVICE_ACCOUNT_DIR || '/var/run/secrets/kubernetes.io/serviceaccount';

export class KubeApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'KubeApiError';
  }
}

export interface KubeTransport {
  (method: string, path: string, body?: unknown, contentType?: string): Promise<{ status: number; body: any }>;
}

export class KubeClient {
  constructor(private readonly transport: KubeTransport) {}

  /** A client for the API server this pod runs under, or null outside a pod / without a token. */
  static inCluster(env: NodeJS.ProcessEnv = process.env): KubeClient | null {
    const host = env.KUBERNETES_SERVICE_HOST;
    const port = env.KUBERNETES_SERVICE_PORT || '443';
    if (!host) return null;
    let ca: Buffer;
    try {
      ca = readFileSync(`${SERVICE_ACCOUNT_DIR}/ca.crt`);
      readFileSync(`${SERVICE_ACCOUNT_DIR}/token`);
    } catch {
      return null;
    }
    const transport: KubeTransport = (method, path, body, contentType = 'application/json') =>
      new Promise((resolve, reject) => {
        const token = readFileSync(`${SERVICE_ACCOUNT_DIR}/token`, 'utf8').trim();
        const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
        const req = httpsRequest(
          {
            host: host.includes(':') ? `[${host}]` : host,
            port: Number(port),
            path,
            method,
            ca,
            timeout: 15_000,
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              ...(payload ? { 'Content-Type': contentType, 'Content-Length': payload.length } : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => {
              if (chunks.reduce((n, x) => n + x.length, 0) < 4 * 1024 * 1024) chunks.push(c);
            });
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              let parsed: any = text;
              try {
                parsed = text ? JSON.parse(text) : null;
              } catch {
                /* plain text, e.g. pod logs */
              }
              resolve({ status: res.statusCode ?? 0, body: parsed });
            });
            res.on('error', reject);
          },
        );
        req.on('timeout', () => req.destroy(new Error('Kubernetes API request timed out')));
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });
    return new KubeClient(transport);
  }

  call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    return this.callWithType<T>(method, path, body);
  }

  /** Same as call, with a body type other than JSON (a merge patch: application/merge-patch+json). */
  async callWithType<T = any>(method: string, path: string, body?: unknown, contentType?: string): Promise<T> {
    const res = await (contentType === undefined ? this.transport(method, path, body) : this.transport(method, path, body, contentType));
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const b = res.body && typeof res.body === 'object' ? res.body : {};
    throw new KubeApiError(
      res.status,
      String(b.reason || ''),
      String(b.message || (typeof res.body === 'string' ? res.body : '') || `HTTP ${res.status}`).slice(0, 2000),
    );
  }

  // ── Jobs (batch/v1) ────────────────────────────────────────────────────────

  createJob(namespace: string, job: object) {
    return this.call('POST', `/apis/batch/v1/namespaces/${namespace}/jobs`, job);
  }

  getJob(namespace: string, name: string) {
    return this.call('GET', `/apis/batch/v1/namespaces/${namespace}/jobs/${name}`);
  }

  async listJobs(namespace: string, labelSelector: string): Promise<any[]> {
    const res = await this.call(
      'GET',
      `/apis/batch/v1/namespaces/${namespace}/jobs?labelSelector=${encodeURIComponent(labelSelector)}`,
    );
    return Array.isArray(res?.items) ? res.items : [];
  }

  /** Delete a Job and its pod. A Job that is already gone counts as deleted. */
  async deleteJob(namespace: string, name: string): Promise<void> {
    try {
      await this.call('DELETE', `/apis/batch/v1/namespaces/${namespace}/jobs/${name}`, {
        kind: 'DeleteOptions',
        apiVersion: 'v1',
        propagationPolicy: 'Background',
      });
    } catch (err) {
      if (err instanceof KubeApiError && err.status === 404) return;
      throw err;
    }
  }

  /**
   * The last lines a Job's pod logged, for the operator. Needs the optional
   * `pods`/`pods/log` read permission; without it this answers null.
   */
  async jobLogTail(namespace: string, jobName: string, lines = 30): Promise<string | null> {
    try {
      const pods = await this.call(
        'GET',
        `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(`job-name=${jobName}`)}`,
      );
      const pod = Array.isArray(pods?.items) ? pods.items[0] : null;
      if (!pod?.metadata?.name) return null;
      const log = await this.call(
        'GET',
        `/api/v1/namespaces/${namespace}/pods/${pod.metadata.name}/log?tailLines=${lines}`,
      );
      return typeof log === 'string' ? log : null;
    } catch {
      return null;
    }
  }
}
