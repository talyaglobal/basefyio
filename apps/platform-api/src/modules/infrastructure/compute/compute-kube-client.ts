import { KubeApiError, KubeClient } from '../../projects/pitr-cluster/kube-client';
import { CNPG_API } from './cnpg-cluster';

/**
 * The few Kubernetes calls the compute worker makes, all in one namespace: CNPG clusters,
 * Secrets and PersistentVolumeClaims, and reading Pods. Small on purpose, so tests run the worker against
 * FakeComputeKubeClient and the Role it needs stays obvious.
 */
export type ComputeKind = 'clusters' | 'secrets' | 'persistentvolumeclaims' | 'pods' | 'resourcequotas';

export interface ComputeKubeClient {
  /** The object, or null when it does not exist. */
  get(kind: ComputeKind, namespace: string, name: string): Promise<any | null>;
  /** Throws a KubeApiError with status 409 when the name is taken. */
  create(kind: ComputeKind, namespace: string, body: object): Promise<any>;
  /** JSON merge patch. */
  patch(kind: ComputeKind, namespace: string, name: string, patch: object): Promise<any>;
  /** False when it was already gone. */
  delete(kind: ComputeKind, namespace: string, name: string): Promise<boolean>;
  list(kind: ComputeKind, namespace: string, labelSelector?: string): Promise<any[]>;
}

export const COMPUTE_KUBE_CLIENT = Symbol('COMPUTE_KUBE_CLIENT');

const BASE: Record<ComputeKind, string> = {
  clusters: CNPG_API,
  secrets: '/api/v1',
  persistentvolumeclaims: '/api/v1',
  pods: '/api/v1',
  resourcequotas: '/api/v1',
};

const path = (kind: ComputeKind, namespace: string, name?: string) =>
  `${BASE[kind]}/namespaces/${encodeURIComponent(namespace)}/${kind}${name ? `/${encodeURIComponent(name)}` : ''}`;

/**
 * The real client: JSON over HTTPS to the API server with the pod's ServiceAccount token and
 * mounted CA, through the same transport the PITR driver uses (`https` from Node, no client
 * library). Only the compute worker builds one; the API process never reads the token.
 */
export class HttpComputeKubeClient implements ComputeKubeClient {
  constructor(private readonly kube: KubeClient) {}

  /** Null outside a pod or without a mounted token. */
  static inCluster(env: NodeJS.ProcessEnv = process.env): HttpComputeKubeClient | null {
    const kube = KubeClient.inCluster(env);
    return kube ? new HttpComputeKubeClient(kube) : null;
  }

  async get(kind: ComputeKind, namespace: string, name: string): Promise<any | null> {
    try {
      return await this.kube.call('GET', path(kind, namespace, name));
    } catch (err) {
      if (err instanceof KubeApiError && err.status === 404) return null;
      throw err;
    }
  }

  create(kind: ComputeKind, namespace: string, body: object): Promise<any> {
    return this.kube.call('POST', path(kind, namespace), body);
  }

  patch(kind: ComputeKind, namespace: string, name: string, patch: object): Promise<any> {
    return this.kube.callWithType('PATCH', path(kind, namespace, name), patch, 'application/merge-patch+json');
  }

  async delete(kind: ComputeKind, namespace: string, name: string): Promise<boolean> {
    try {
      await this.kube.call('DELETE', path(kind, namespace, name), {
        kind: 'DeleteOptions',
        apiVersion: 'v1',
        propagationPolicy: 'Background',
      });
      return true;
    } catch (err) {
      if (err instanceof KubeApiError && err.status === 404) return false;
      throw err;
    }
  }

  async list(kind: ComputeKind, namespace: string, labelSelector?: string): Promise<any[]> {
    const q = labelSelector ? `?labelSelector=${encodeURIComponent(labelSelector)}` : '';
    const res = await this.kube.call('GET', `${path(kind, namespace)}${q}`);
    return Array.isArray(res?.items) ? res.items : [];
  }
}
