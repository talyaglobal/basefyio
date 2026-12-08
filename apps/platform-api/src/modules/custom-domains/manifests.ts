import type { DomainKind } from './hostname';

/**
 * The cluster objects one custom domain needs: a cert-manager Certificate and an Ingress that sends the
 * hostname to the API Service. The same objects whether the API creates them (provisioner "kubernetes")
 * or an operator applies them by hand (provisioner "manual"). Ingress annotations match the api Ingress
 * in ts_cluster (projects/basefyio/apps/api/ingress.yaml) so SSE and uploads behave the same.
 */

export interface ManifestOptions {
  namespace: string;
  serviceName: string;
  servicePort: number;
  /** Issuer for customer domains (HTTP-01 through ingress-nginx). */
  issuerKind: 'Issuer' | 'ClusterIssuer';
  issuerName: string;
  /** ClusterIssuer for names under the platform suffix (DNS-01 on the platform's zone). */
  platformIssuer: string;
}

export interface DomainForManifest {
  id: string;
  hostname: string;
  kind: DomainKind;
  projectId: string;
}

const MANAGED_BY = 'basefyio-platform-api';

/** Kubernetes object name for a domain: stable, DNS-1123, independent of the hostname text. */
export function objectName(domainId: string): string {
  const compact = domainId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  if (!compact) throw new Error('domain id is empty');
  return `custom-domain-${compact}`;
}

export function renderManifests(d: DomainForManifest, o: ManifestOptions): { certificate: any; ingress: any } {
  const name = objectName(d.id);
  const secretName = `${name}-tls`;
  const labels = {
    'app.kubernetes.io/managed-by': MANAGED_BY,
    'basefyio.com/custom-domain': 'true',
    'basefyio.com/custom-domain-id': name.replace('custom-domain-', ''),
  };
  const issuerRef =
    d.kind === 'platform'
      ? { kind: 'ClusterIssuer', name: o.platformIssuer }
      : { kind: o.issuerKind, name: o.issuerName };

  const certificate = {
    apiVersion: 'cert-manager.io/v1',
    kind: 'Certificate',
    metadata: { name, namespace: o.namespace, labels, annotations: { 'basefyio.com/hostname': d.hostname } },
    spec: { secretName, dnsNames: [d.hostname], issuerRef, privateKey: { rotationPolicy: 'Always' } },
  };

  const ingress = {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: {
      name,
      namespace: o.namespace,
      // No `app: api` label: a selector aimed at the api's own objects (kubectl -l app=api) must not catch these.
      labels,
      annotations: {
        'basefyio.com/hostname': d.hostname,
        'basefyio.com/project-id': d.projectId,
        'nginx.ingress.kubernetes.io/proxy-buffering': 'off',
        'nginx.ingress.kubernetes.io/proxy-request-buffering': 'off',
        'nginx.ingress.kubernetes.io/proxy-read-timeout': '3600',
        'nginx.ingress.kubernetes.io/proxy-send-timeout': '3600',
        'nginx.ingress.kubernetes.io/proxy-body-size': '0',
      },
    },
    spec: {
      ingressClassName: 'nginx',
      tls: [{ hosts: [d.hostname], secretName }],
      rules: [
        {
          host: d.hostname,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: { service: { name: o.serviceName, port: { number: o.servicePort } } },
              },
            ],
          },
        },
      ],
    },
  };
  return { certificate, ingress };
}

/** The two objects as one YAML-compatible JSON document stream, for an operator to `kubectl apply -f -`. */
export function renderManifestText(d: DomainForManifest, o: ManifestOptions): string {
  const { certificate, ingress } = renderManifests(d, o);
  return [certificate, ingress].map((x) => JSON.stringify(x, null, 2)).join('\n---\n') + '\n';
}
