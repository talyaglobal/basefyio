import { readFileSync } from 'fs';
import { request as httpsRequest } from 'https';
import { objectName, renderManifests, DomainForManifest, ManifestOptions } from './manifests';

/** What the service needs from whoever creates the cluster objects. */
export interface DomainProvisioner {
  readonly mode: 'manual' | 'kubernetes';
  /** Create or update the Certificate and Ingress. Manual mode does nothing (an operator applies them). */
  apply(d: DomainForManifest): Promise<void>;
  /** Certificate state: ready, failed (with the reason), or still waiting. Manual mode: unknown. */
  certificate(d: DomainForManifest): Promise<{ ready: boolean; failed: boolean; message?: string } | null>;
  /** Delete both objects; a missing object is not an error. */
  remove(d: DomainForManifest): Promise<void>;
  /**
   * Objects this API created (by label), for the orphan sweep: a domain row that vanished with its project
   * (hard delete cascades) must not leave an Ingress serving the hostname. Absent in manual mode.
   */
  listManaged?(): Promise<ManagedObject[]>;
  /** Delete one managed object by kind and name; a missing object is not an error. */
  removeManaged?(o: ManagedObject): Promise<void>;
}

export interface ManagedObject {
  kind: 'Ingress' | 'Certificate';
  name: string;
  createdAt: Date | null;
}

export class ManualProvisioner implements DomainProvisioner {
  readonly mode = 'manual' as const;
  async apply(): Promise<void> {}
  async certificate(): Promise<null> {
    return null;
  }
  async remove(): Promise<void> {}
}

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';
const FIELD_MANAGER = 'basefyio-platform-api';

/**
 * Talks to the Kubernetes API with the pod's service account (needs the Role in
 * .claude/notes/custom-domains-ts-cluster-manifests/rbac.yaml and automountServiceAccountToken: true).
 * Server-side apply keeps it idempotent: applying twice changes nothing.
 */
export class KubernetesProvisioner implements DomainProvisioner {
  readonly mode = 'kubernetes' as const;

  constructor(
    private readonly opts: ManifestOptions,
    private readonly host = process.env.KUBERNETES_SERVICE_HOST || 'kubernetes.default.svc',
    private readonly port = process.env.KUBERNETES_SERVICE_PORT || '443',
  ) {}

  private call(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<{ status: number; json: any }> {
    const token = readFileSync(`${SA_DIR}/token`, 'utf8').trim();
    const ca = readFileSync(`${SA_DIR}/ca.crt`);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          host: this.host,
          port: Number(this.port),
          method,
          path,
          ca,
          timeout: 10_000,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(payload ? { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(payload) } : {}),
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (text += c));
          res.on('end', () => {
            let json: any = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = { message: text.slice(0, 300) };
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('Kubernetes API timed out')));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  private paths(name: string) {
    const ns = encodeURIComponent(this.opts.namespace);
    return {
      certificate: `/apis/cert-manager.io/v1/namespaces/${ns}/certificates/${name}`,
      ingress: `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${name}`,
    };
  }

  async apply(d: DomainForManifest): Promise<void> {
    const { certificate, ingress } = renderManifests(d, this.opts);
    const p = this.paths(objectName(d.id));
    const q = `?fieldManager=${FIELD_MANAGER}&force=true`;
    for (const [path, obj] of [[p.certificate, certificate], [p.ingress, ingress]] as const) {
      // A JSON body is valid YAML, so it can be sent as an apply patch.
      const r = await this.call('PATCH', path + q, obj, 'application/apply-patch+yaml');
      if (r.status >= 300) throw new Error(`Kubernetes refused ${obj.kind}: ${r.status} ${r.json?.message ?? ''}`.trim());
    }
  }

  async certificate(d: DomainForManifest) {
    const r = await this.call('GET', this.paths(objectName(d.id)).certificate);
    if (r.status === 404) return { ready: false, failed: false, message: 'The certificate has not been requested yet.' };
    if (r.status >= 300) throw new Error(`Kubernetes: ${r.status} ${r.json?.message ?? ''}`.trim());
    return certificateState(r.json);
  }

  async remove(d: DomainForManifest): Promise<void> {
    const p = this.paths(objectName(d.id));
    for (const path of [p.ingress, p.certificate]) {
      const r = await this.call('DELETE', path);
      if (r.status >= 300 && r.status !== 404) throw new Error(`Kubernetes: ${r.status} ${r.json?.message ?? ''}`.trim());
    }
    // The certificate's Secret outlives the Certificate unless cert-manager runs with
    // --enable-certificate-owner-ref. Deleting it is best effort: the Role may rightly not allow touching
    // Secrets, and a leftover key of a removed hostname serves nothing (no Ingress names it).
    const ns = encodeURIComponent(this.opts.namespace);
    await this.call('DELETE', `/api/v1/namespaces/${ns}/secrets/${objectName(d.id)}-tls`).catch(() => undefined);
  }

  async listManaged(): Promise<ManagedObject[]> {
    const ns = encodeURIComponent(this.opts.namespace);
    const selector = `?labelSelector=${encodeURIComponent(MANAGED_SELECTOR)}`;
    const out: ManagedObject[] = [];
    for (const [kind, path] of [
      ['Ingress', `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses`],
      ['Certificate', `/apis/cert-manager.io/v1/namespaces/${ns}/certificates`],
    ] as const) {
      const r = await this.call('GET', path + selector);
      // A failed list must stop the sweep: an empty answer would otherwise look like "nothing to keep".
      if (r.status >= 300) throw new Error(`Kubernetes: ${r.status} ${r.json?.message ?? ''}`.trim());
      out.push(...managedObjectsFrom(kind, r.json));
    }
    return out;
  }

  async removeManaged(o: ManagedObject): Promise<void> {
    if (!isManagedName(o.name)) throw new Error(`refusing to delete ${o.kind} ${o.name}: not a custom domain object`);
    const p = this.paths(o.name);
    const r = await this.call('DELETE', o.kind === 'Ingress' ? p.ingress : p.certificate);
    if (r.status >= 300 && r.status !== 404) throw new Error(`Kubernetes: ${r.status} ${r.json?.message ?? ''}`.trim());
    if (o.kind === 'Certificate') {
      const ns = encodeURIComponent(this.opts.namespace);
      await this.call('DELETE', `/api/v1/namespaces/${ns}/secrets/${o.name}-tls`).catch(() => undefined);
    }
  }
}

/** Label selector of every object the API creates for a custom domain. */
export const MANAGED_SELECTOR = 'app.kubernetes.io/managed-by=basefyio-platform-api,basefyio.com/custom-domain=true';

export function isManagedName(name: string): boolean {
  return /^custom-domain-[a-z0-9]{1,20}$/.test(name);
}

/** Names and ages from a Kubernetes list answer; anything not named like ours is ignored. */
export function managedObjectsFrom(kind: ManagedObject['kind'], list: any): ManagedObject[] {
  const items: any[] = Array.isArray(list?.items) ? list.items : [];
  return items
    .map((i) => {
      const ts = i?.metadata?.creationTimestamp ? new Date(i.metadata.creationTimestamp) : null;
      return { kind, name: String(i?.metadata?.name ?? ''), createdAt: ts && !isNaN(ts.getTime()) ? ts : null };
    })
    .filter((o) => isManagedName(o.name));
}

/**
 * Read a cert-manager Certificate's status. Ready=True means issued. cert-manager keeps retrying with
 * back-off after a failure, so "failed" is only reported once it has failed repeatedly.
 */
export function certificateState(cert: any): { ready: boolean; failed: boolean; message?: string } {
  const conditions: any[] = Array.isArray(cert?.status?.conditions) ? cert.status.conditions : [];
  const ready = conditions.find((c) => c?.type === 'Ready');
  if (ready?.status === 'True') return { ready: true, failed: false };
  const failures = Number(cert?.status?.failedIssuanceAttempts ?? 0);
  const message = typeof ready?.message === 'string' ? ready.message.slice(0, 300) : undefined;
  return { ready: false, failed: failures >= 3, message };
}
