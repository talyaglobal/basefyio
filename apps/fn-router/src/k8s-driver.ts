/**
 * Kubernetes driver (plan Stage 7): one sandbox pod per project, one short-lived pod per build.
 *
 * Isolation comes from the pod, not from the runtime process:
 * - RuntimeClass `gvisor-fn` (a user-space kernel between function code and the node), on nodes labelled and
 *   tainted `basefyio.com/fn=true` so no platform workload shares a kernel or a node with tenant code.
 * - No service-account token, no service links, non-root, every capability dropped, read-only root, seccomp
 *   RuntimeDefault, CPU, memory and ephemeral-storage limits.
 * - Each pod holds only the token of its own project (fn-wire.ts projectRuntimeToken), and the router binds every
 *   log event it sends to that project. A pod refuses calls for any other project (FN_PROJECT).
 * - The network is the manifests' job (deploy/k8s/functions): default-deny, ingress from the router only, egress to
 *   the egress proxy and the router's ingest only.
 * - Builds run in their own pods (FN_BUILD_ONLY), deleted after each build: code a build pulls never shares a pod
 *   with code that runs.
 *
 * The client talks to the API server with the router's service account (RBAC: pods in the sandbox namespace only)
 * and has no dependencies. Pod names are derived from the project and the image, so several router replicas agree
 * on the same pod; the last use is kept on the pod (annotation) so a replica never reaps a pod another one uses.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { projectRuntimeToken } from './fn-wire.ts';
import type { RuntimeDriver, Target } from './driver.ts';

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';
/**
 * Until when a replica may still have a call on the pod: set at each use to now + the longest call (N8). Each router
 * process writes its own key (`in-use-until.<replica>`), so one replica's write never hides another's calls (Stage
 * 13: a pod is never recycled while any replica may still be in a call on it); the shared key is written too, for
 * routers of the previous version during a rollout.
 */
const LAST_USED = 'basefyio.com/in-use-until';
/** How often a replica refreshes its in-use-until on a pod in use; the value covers a call starting just after a write. */
const ANNOTATE_EVERY_MS = 30_000;
const PROJECT_ANNOTATION = 'basefyio.com/project';

export interface Resources {
  /** Limits. */
  cpu: string;
  memory: string;
  /** Requests (what the namespace quota counts); default the limits. */
  cpuRequest?: string;
  memoryRequest?: string;
  /** Size of the scratch volume (/tmp) and the build cache, each. */
  scratch: string;
}

export interface K8sDriverOptions {
  /** API server, e.g. https://kubernetes.default.svc. */
  apiUrl: string;
  /** Bearer token, read on every request (projected tokens rotate). Default: the service account's token file. */
  token?: () => string;
  /** CA bundle (PEM) of the API server. Default: the service account's ca.crt when present. */
  ca?: string;
  namespace: string;
  image: string;
  /** The router's runtime token; each pod receives the token derived for its project. */
  master: string;
  /** Where sandbox pods send log batches (the router's /v1/ingest, reachable from the sandbox namespace). */
  logSinkUrl: string;
  runtimeClassName?: string | null;
  /** Node label and taint that mark function nodes (key=value). Empty = no placement constraint (tests). */
  nodeSelector?: Record<string, string>;
  tolerations?: Array<Record<string, string>>;
  sandbox?: Resources;
  build?: Resources;
  imagePullSecrets?: string[];
  /** Extra environment for every pod (limits of the supervisor, FN_DENY_NET...). */
  env?: Record<string, string>;
  /** A sandbox idle this long is deleted. */
  idleMs?: number;
  /** At most this many sandbox pods; past it the least recently used idle one is evicted. */
  maxPods?: number;
  /**
   * At most this many sandboxes per team (N4): past it, the team's own least recently used idle sandbox makes room,
   * so a few teams with many warm projects cannot hold every sandbox.
   */
  maxPodsPerOwner?: number;
  /** At most this many build pods at once (all replicas); a build past it is refused, never queued into the quota. */
  maxBuilds?: number;
  /** At most this many build pods of one team at once (MEDIUM-2), so a few teams cannot hold every build slot. */
  maxBuildsPerOwner?: number;
  /**
   * At the pod cap with no idle pod to evict, a team below its fair share (maxPods / teams holding sandboxes) may
   * take a pod of the team holding the most that has had no call for this long, even if not idle for evictIdleMs
   * (MEDIUM-2). Default 15 s.
   */
  fairIdleMs?: number;
  /** How long a new sandbox may wait for room before it is refused (bounded queue, MEDIUM-2). Default 0. */
  capacityWaitMs?: number;
  /**
   * At most this many distinct teams hold sandboxes at once: a team without one gets a slot only by an idle pod of a
   * single-pod team, else it is refused (pool fill by many small teams). Default unlimited.
   */
  maxTeams?: number;
  /** At most this many sandboxes across all teams of one account (the team owner). Default unlimited. */
  maxPodsPerAccount?: number;
  /** At most this many build pods across all teams of one account. Default unlimited. */
  maxBuildsPerAccount?: number;
  /** A pod must be idle this long before it may be evicted for another project (covers calls on other replicas). */
  evictIdleMs?: number;
  readyTimeoutMs?: number;
  /** How long a Ready pod may stay unreachable from the router (NetworkPolicy catch-up); 0 = do not check (tests). */
  reachableTimeoutMs?: number;
  /** Build pods older than this are reaped (a router that died mid-build). */
  buildMaxAgeMs?: number;
  /**
   * A sandbox older than this is recycled once nobody uses it (idle for evictIdleMs), so no pod lives for ever
   * under a steady trickle of calls. Default 24 h; 0 = never.
   */
  sandboxMaxAgeMs?: number;
  sweepIntervalMs?: number;
  /** The longest call a pod may be in the middle of (wall clock plus slack); pods are not reaped before it ends. */
  maxCallMs?: number;
  /** Service names a pod must reach (the egress proxy): pinned in the pod's /etc/hosts, as the pod has no DNS (N2). */
  pinHosts?: string[];
  /** Tests only: allow pods without a RuntimeClass and images by tag. */
  unsafeForTests?: boolean;
  /** How the router reaches a pod. Default http://<podIP>:9000. */
  podUrl?: (pod: Pod) => string;
  log?: (line: Record<string, unknown>) => void;
}

export interface Pod {
  metadata: {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    creationTimestamp?: string;
    deletionTimestamp?: string;
  };
  spec?: Record<string, unknown>;
  status?: { phase?: string; podIP?: string; conditions?: Array<{ type: string; status: string }> };
}

const short = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n);
const DEFAULT_SANDBOX: Resources = { cpu: '1', memory: '1Gi', cpuRequest: '250m', memoryRequest: '256Mi', scratch: '1Gi' };
const DEFAULT_BUILD: Resources = { cpu: '1', memory: '1Gi', cpuRequest: '500m', memoryRequest: '512Mi', scratch: '2Gi' };

export class KubeError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** No room for a pod. `team`: the caller's team holds its share (answered 429); `global`: the platform is full (503). */
export class CapacityError extends Error {
  readonly scope: 'team' | 'global';
  constructor(message: string, scope: 'team' | 'global') {
    super(message);
    this.scope = scope;
  }
}

/** The pod for a project or a build. Exported so the tests can check every isolation field. */
export function podManifest(
  o: Pick<K8sDriverOptions, 'namespace' | 'image' | 'runtimeClassName' | 'nodeSelector' | 'tolerations' | 'imagePullSecrets' | 'env' | 'logSinkUrl'> & {
    hostAliases?: Array<{ ip: string; hostnames: string[] }>;
    owner?: string;
    account?: string;
  },
  role: 'sandbox' | 'build',
  name: string,
  project: string,
  token: string,
  res: Resources,
): Pod & { apiVersion: string; kind: string } {
  const env: Record<string, string> = {
    ...(o.env ?? {}),
    FN_RUNTIME_TOKEN: token,
    FN_PROJECT: project,
    FN_RUNTIME_PORT: '9000',
    FN_LOG_SINK_URL: o.logSinkUrl,
  };
  if (role === 'build') env.FN_BUILD_ONLY = '1';
  else env.FN_NO_BUILD = '1';
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name,
      labels: {
        'app.kubernetes.io/name': role === 'sandbox' ? 'fn-sandbox' : 'fn-build',
        'app.kubernetes.io/part-of': 'basefyio-functions',
        'basefyio.com/role': role,
        'basefyio.com/project-hash': short(project, 40),
        'basefyio.com/image-hash': short(o.image, 12),
        'basefyio.com/owner-hash': o.owner ? short(o.owner, 40) : 'none',
        'basefyio.com/account-hash': o.account ? short(o.account, 40) : 'none',
      },
      annotations: { [PROJECT_ANNOTATION]: project, [LAST_USED]: new Date().toISOString() },
    },
    spec: {
      ...(o.runtimeClassName ? { runtimeClassName: o.runtimeClassName } : {}),
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
      restartPolicy: 'Never',
      // The supervisor gives each function its shutdown signal and 5 s of grace (Stage 15), then flushes its logs.
      terminationGracePeriodSeconds: 12,
      // No DNS (N2): a name lookup would carry data out in the query, past the allow-list. The pod reaches only the
      // router and the egress proxy, pinned in /etc/hosts; a function's own hosts are resolved by the proxy.
      dnsPolicy: 'None',
      dnsConfig: { nameservers: ['127.0.0.1'], searches: [], options: [{ name: 'ndots', value: '1' }] },
      ...(o.hostAliases?.length ? { hostAliases: o.hostAliases } : {}),
      ...(o.nodeSelector && Object.keys(o.nodeSelector).length ? { nodeSelector: o.nodeSelector } : {}),
      ...(o.tolerations?.length ? { tolerations: o.tolerations } : {}),
      ...(o.imagePullSecrets?.length ? { imagePullSecrets: o.imagePullSecrets.map((n) => ({ name: n })) } : {}),
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 10001,
        runAsGroup: 10001,
        fsGroup: 10001,
        seccompProfile: { type: 'RuntimeDefault' },
      },
      containers: [
        {
          name: 'runtime',
          image: o.image,
          imagePullPolicy: 'IfNotPresent',
          env: Object.entries(env).map(([k, v]) => ({ name: k, value: v })),
          ports: [{ name: 'http', containerPort: 9000, protocol: 'TCP' }],
          resources: {
            requests: { cpu: res.cpuRequest ?? res.cpu, memory: res.memoryRequest ?? res.memory, 'ephemeral-storage': res.scratch },
            limits: { cpu: res.cpu, memory: res.memory, 'ephemeral-storage': doubled(res.scratch) },
          },
          securityContext: {
            allowPrivilegeEscalation: false,
            privileged: false,
            readOnlyRootFilesystem: true,
            runAsNonRoot: true,
            capabilities: { drop: ['ALL'] },
          },
          readinessProbe: { httpGet: { path: '/healthz', port: 9000 }, periodSeconds: 2, timeoutSeconds: 2 },
          volumeMounts: [
            // Function code, scratch and sockets. emptyDir cannot be mounted noexec; nothing a function writes can
            // run anyway: the supervisor starts only deno with --allow-run off and a scrubbed environment (F2), and
            // gVisor sits between the process and the node.
            { name: 'tmp', mountPath: '/tmp' },
            { name: 'build-cache', mountPath: '/var/cache/bf-build' },
          ],
        },
      ],
      volumes: [
        { name: 'tmp', emptyDir: { sizeLimit: res.scratch } },
        { name: 'build-cache', emptyDir: { sizeLimit: res.scratch } },
      ],
    },
  };
}

function doubled(q: string): string {
  const m = /^(\d+)(\w*)$/.exec(q);
  return m ? `${Number(m[1]) * 2}${m[2]}` : q;
}

function ready(p: Pod): boolean {
  return (
    p.status?.phase === 'Running' &&
    !!p.status.podIP &&
    !p.metadata.deletionTimestamp &&
    !!p.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')
  );
}

function finished(p: Pod): boolean {
  return p.status?.phase === 'Failed' || p.status?.phase === 'Succeeded';
}

export class KubernetesDriver implements RuntimeDriver {
  readonly kind = 'kubernetes' as const;
  private readonly o: K8sDriverOptions;
  private readonly api: URL;
  private readonly ca?: string;
  private readonly imageHash: string;
  private readonly cache = new Map<string, { target: Target; name: string; checkedAt: number }>();
  private readonly creating = new Map<string, Promise<Target>>();
  private readonly lastUsed = new Map<string, number>();
  private readonly annotatedAt = new Map<string, number>();
  /** The in-use-until value this replica last wrote per project (its own calls are known exactly). */
  private readonly annotatedUntil = new Map<string, string>();
  /** This router process's own in-use-until key. */
  private readonly replicaKey = `${LAST_USED}.${randomBytes(4).toString('hex')}`;
  private readonly inflight = new Map<string, number>();
  private readonly timer: NodeJS.Timeout | null;
  private readonly log: (line: Record<string, unknown>) => void;
  private counts: { sandbox: number; build: number } | null = null;

  constructor(o: K8sDriverOptions) {
    if (!o.master || o.master.length < 16) throw new Error('FN_RUNTIME_TOKEN (at least 16 characters) is required');
    if (!o.namespace || !o.image || !o.logSinkUrl) throw new Error('FN_K8S_NAMESPACE, FN_K8S_IMAGE and FN_K8S_LOG_SINK_URL are required');
    if (!o.unsafeForTests) {
      // N6: tenant code never runs without the sandbox runtime; N7: the runtime image is pinned by digest.
      if (!o.runtimeClassName) throw new Error('FN_K8S_RUNTIME_CLASS is required (gvisor-fn); tenant pods never run without it');
      if (!/@sha256:[0-9a-f]{64}$/.test(o.image)) throw new Error('FN_K8S_IMAGE must be pinned by digest (image@sha256:...)');
    }
    this.o = o;
    this.api = new URL(o.apiUrl);
    this.ca = o.ca ?? (this.api.protocol === 'https:' ? tryRead(`${SA_DIR}/ca.crt`) : undefined);
    this.imageHash = short(o.image, 12);
    this.log = o.log ?? ((line) => process.stdout.write(JSON.stringify(line) + '\n'));
    const every = o.sweepIntervalMs ?? 60_000;
    this.timer = every > 0 ? setInterval(() => void this.sweep().catch((e) => this.warn('sweep', e)), every) : null;
    this.timer?.unref();
  }

  private sandboxName(project: string) {
    return `fn-p-${short(project, 24)}-${this.imageHash.slice(0, 8)}`;
  }

  async target(project: string, owner?: string, account?: string): Promise<Target> {
    this.inflight.set(project, (this.inflight.get(project) ?? 0) + 1);
    try {
      const t = await this.ensure(project, owner, account);
      this.used(project);
      return t;
    } catch (err) {
      this.release(project);
      throw err;
    }
  }

  touch(project: string): void {
    this.release(project);
    this.used(project);
  }

  /**
   * Before the router sends a load (the function's secrets) to a pod: ask the pod which project it serves, so a pod IP
   * reused by another project's new pod inside the cache window never receives the body (N9).
   */
  async verify(project: string, t: Target): Promise<boolean> {
    // Challenge and response: the token itself never goes to a pod that has not proven it holds it (L2).
    const nonce = randomBytes(24).toString('base64url');
    try {
      const r = await fetch(`${t.base}/v1/identity`, { headers: { 'x-bf-challenge': nonce }, signal: AbortSignal.timeout(5_000) });
      const j = r.ok ? ((await r.json()) as { project?: string; proof?: string }) : null;
      if (!r.ok) await r.body?.cancel().catch(() => {});
      const want = createHmac('sha256', t.token).update(`identity.${nonce}`).digest();
      const got = Buffer.from(typeof j?.proof === 'string' && /^[0-9a-f]{64}$/.test(j.proof) ? j.proof : '', 'hex');
      if (j?.project === project && got.length === want.length && timingSafeEqual(got, want)) return true;
    } catch { /* unreachable */ }
    this.cache.delete(project);
    return false;
  }

  /** A pod that did not answer: forget it, so the next call checks it again (and replaces it when gone). */
  unreachable(project: string): void {
    this.cache.delete(project);
  }

  async buildTarget(project: string, owner?: string, account?: string) {
    const token = projectRuntimeToken(this.o.master, project);
    const builds = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent('basefyio.com/role=build')}`)) as { items: Pod[] };
    const running = (builds.items ?? []).filter((p) => !p.metadata.deletionTimestamp && !finished(p));
    if (account && this.o.maxBuildsPerAccount && running.filter((p) => p.metadata.labels?.['basefyio.com/account-hash'] === short(account, 40)).length >= this.o.maxBuildsPerAccount) {
      throw new CapacityError('build capacity of this account reached', 'team');
    }
    if (running.length >= (this.o.maxBuilds ?? 10)) throw new CapacityError('build capacity reached', 'global');
    const manifest = async (name: string) => podManifest({ ...this.o, owner, account, hostAliases: await this.hostAliases() }, 'build', name, project, token, this.o.build ?? DEFAULT_BUILD);
    let name = '';
    if (owner) {
      // A team's builds take named slots (fn-b-<team>-0, -1 ...): Kubernetes refuses a second pod of the same name, so
      // the per-team cap holds across router replicas without a check-then-create race (MEDIUM-2).
      const slots = Math.max(1, this.o.maxBuildsPerOwner ?? 2);
      for (let i = 0; i < slots && !name; i++) {
        const slot = `fn-b-${short(owner, 16)}-${i}`;
        try {
          await this.create(await manifest(slot), project);
          name = slot;
        } catch (err) {
          if (!(err instanceof KubeError && err.status === 409)) throw err;
          // A slot held by a finished or stale pod is freed for the next build.
          const held = await this.getPod(slot).catch(() => null);
          const stale = held && (finished(held) || Date.now() - (Date.parse(held.metadata.creationTimestamp ?? '') || Date.now()) > (this.o.buildMaxAgeMs ?? 15 * 60_000));
          if (stale) await this.deletePod(slot).catch(() => {});
        }
      }
      if (!name) throw new CapacityError('build capacity of this team reached', 'team');
    } else {
      name = `fn-b-${short(project, 16)}-${randomBytes(4).toString('hex')}`;
      await this.create(await manifest(name), project);
    }
    const release = async () => {
      await this.deletePod(name);
    };
    try {
      const ready = await this.waitReady(name);
      const base = this.url(ready);
      await this.waitReachable(base);
      return { base, token, release };
    } catch (err) {
      await release().catch(() => {});
      throw err;
    }
  }

  /**
   * Deleting the pod unloads every function of the project at once. Its build pods go too: an unload is the
   * project's delete (or the orphan sweep of the API), and nothing of a deleted project may keep running.
   */
  async unload(project: string): Promise<Target | null> {
    this.cache.delete(project);
    const pods = [...(await this.projectPods(project, 'sandbox')), ...(await this.projectPods(project, 'build'))];
    await Promise.all(pods.map((p) => this.deletePod(p.metadata.name)));
    if (pods.length) this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'unloaded', pods: pods.length });
    return null;
  }

  /** Projects with a live sandbox or build pod (the API's orphan sweep compares them with its database). */
  async projects(): Promise<string[]> {
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent('app.kubernetes.io/part-of=basefyio-functions')}`)) as { items: Pod[] };
    const out = new Set<string>();
    for (const p of list.items ?? []) {
      if (p.metadata.deletionTimestamp) continue;
      const project = p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '';
      if (project) out.add(project);
    }
    return [...out].sort();
  }

  /** Pod counts by role as of the last sweep (one cluster-wide value; every replica reports the same). */
  stats(): { sandbox: number; build: number } | null {
    return this.counts;
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
  }

  /** Delete idle sandboxes, finished pods, pods of an older image and stale build pods. */
  async sweep(now = Date.now()): Promise<string[]> {
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent('app.kubernetes.io/part-of=basefyio-functions')}`)) as { items: Pod[] };
    const idle = this.o.idleMs ?? 10 * 60_000;
    const maxAge = this.o.sandboxMaxAgeMs ?? 24 * 3_600_000;
    const gone: string[] = [];
    const counts = { sandbox: 0, build: 0 };
    for (const p of list.items ?? []) {
      if (p.metadata.deletionTimestamp) continue;
      const role = p.metadata.labels?.['basefyio.com/role'];
      if (role === 'sandbox' || role === 'build') counts[role] += 1;
      const project = p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '';
      const created = Date.parse(p.metadata.creationTimestamp ?? '') || now;
      let reap = finished(p);
      if (role === 'build') reap ||= now - created > (this.o.buildMaxAgeMs ?? 15 * 60_000);
      else if (role === 'sandbox') {
        const busy = (this.inflight.get(project) ?? 0) > 0;
        const quiet = now - this.lastSeen(p, project);
        reap ||= !busy && quiet > idle;
        // A pod of another image (a rollout, or a router of the other version still serving): only once nobody uses
        // it, so two router versions never reap each other's pods under a call (N8).
        reap ||= !busy && p.metadata.labels?.['basefyio.com/image-hash'] !== this.imageHash && quiet > (this.o.evictIdleMs ?? 60_000);
        // Past its maximum age: recycled at the next quiet moment (the next call starts a fresh pod).
        reap ||= maxAge > 0 && !busy && now - created > maxAge && quiet > (this.o.evictIdleMs ?? 60_000);
      }
      if (!reap) continue;
      if (role === 'sandbox' && this.cache.get(project)?.name === p.metadata.name) this.cache.delete(project);
      await this.deletePod(p.metadata.name).catch((e) => this.warn('delete', e));
      gone.push(p.metadata.name);
      if (role === 'sandbox' || role === 'build') counts[role] -= 1;
    }
    this.counts = counts;
    if (gone.length) this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'reaped', pods: gone.length });
    return gone;
  }

  // ---------------------------------------------------------------- internals

  private release(project: string) {
    const n = (this.inflight.get(project) ?? 1) - 1;
    if (n > 0) this.inflight.set(project, n);
    else this.inflight.delete(project);
  }

  private used(project: string) {
    const now = Date.now();
    this.lastUsed.set(project, now);
    const cached = this.cache.get(project);
    // Last use on the pod itself, at most twice a minute: the sweep of any replica reads it.
    if (cached && now - (this.annotatedAt.get(project) ?? 0) > ANNOTATE_EVERY_MS) {
      this.annotatedAt.set(project, now);
      // A call may start just before the next refresh is due: the value covers the longest call from then.
      const until = new Date(now + (this.o.maxCallMs ?? 160_000) + ANNOTATE_EVERY_MS).toISOString();
      this.annotatedUntil.set(project, until);
      void this.kube('PATCH', `${this.podsPath()}/${cached.name}`, { metadata: { annotations: { [LAST_USED]: until, [this.replicaKey]: until } } }, 'application/merge-patch+json').catch(
        (e) => this.warn('annotate', e),
      );
    }
  }

  /**
   * When the pod was last in use as far as any replica knows. A value this replica wrote itself stands for its own
   * calls, which it tracks exactly: its last use counts instead. Another replica's value covers its longest call.
   */
  private lastSeen(p: Pod, project: string): number {
    // Every replica's own key counts, except this process's (its calls are tracked exactly); the shared key counts unless
    // this process wrote its current value (then any other new-version replica's calls are on its own key).
    let annotated = 0;
    for (const [k, v] of Object.entries(p.metadata.annotations ?? {})) {
      if (k === this.replicaKey) continue;
      if (k === LAST_USED) {
        if (v !== '' && v !== this.annotatedUntil.get(project)) annotated = Math.max(annotated, Date.parse(v) || 0);
      } else if (k.startsWith(`${LAST_USED}.`)) annotated = Math.max(annotated, Date.parse(v) || 0);
    }
    const created = Date.parse(p.metadata.creationTimestamp ?? '') || 0;
    return Math.max(annotated, created, this.lastUsed.get(project) ?? 0);
  }

  private async ensure(project: string, owner?: string, account?: string): Promise<Target> {
    const cached = this.cache.get(project);
    if (cached && Date.now() - cached.checkedAt < 30_000) return cached.target;
    const pending = this.creating.get(project);
    if (pending) return pending;
    const p = this.locate(project, owner, account).finally(() => this.creating.delete(project));
    this.creating.set(project, p);
    return p;
  }

  private async locate(project: string, owner?: string, account?: string): Promise<Target> {
    const name = this.sandboxName(project);
    const token = projectRuntimeToken(this.o.master, project);
    let pod = await this.getPod(name);
    if (pod && (finished(pod) || pod.metadata.deletionTimestamp)) {
      await this.deletePod(name);
      await this.waitGone(name);
      pod = null;
    }
    if (!pod) {
      // Room for one more: the team's own cap, then the global cap; wait a little for room before refusing.
      const deadline = Date.now() + (this.o.capacityWaitMs ?? 0);
      for (;;) {
        try {
          await this.ownerRoom(project, owner);
          await this.accountRoom(project, account);
          await this.teamRoom(project, owner);
          await this.makeRoom(project, false, owner);
          break;
        } catch (err) {
          // A team or account at its own share does not wait: only its own calls can free room (INFO).
          if (!(err instanceof CapacityError) || err.scope === 'team' || Date.now() + 1_000 > deadline) {
            if (err instanceof CapacityError) this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'refused', scope: err.scope, owner: owner ? short(owner, 40) : 'none' });
            throw err;
          }
          await new Promise((r) => setTimeout(r, 1_000));
        }
      }
      try {
        await this.create(podManifest({ ...this.o, owner, account, hostAliases: await this.hostAliases() }, 'sandbox', name, project, token, this.o.sandbox ?? DEFAULT_SANDBOX), project);
        this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'created', pod: name });
      } catch (err) {
        if (!(err instanceof KubeError && err.status === 409)) throw err; // another replica created it
      }
    }
    const up = pod && ready(pod) ? pod : await this.waitReady(name);
    const target = { base: this.url(up), token };
    await this.waitReachable(target.base);
    this.cache.set(project, { target, name, checkedAt: Date.now() });
    return target;
  }

  /**
   * Create a pod. When the namespace quota refuses it (the quota is the hard ceiling behind maxPods, N4), evict the
   * least recently used idle sandbox and try once more.
   */
  private async create(pod: Pod, project: string) {
    try {
      await this.kube('POST', this.podsPath(), pod);
    } catch (err) {
      if (!(err instanceof KubeError && err.status === 403 && /exceeded quota/i.test(err.message))) throw err;
      await this.makeRoom(project, true);
      await this.kube('POST', this.podsPath(), pod);
    }
  }

  /** Before a new sandbox of a team at its cap: evict that team's least recently used idle sandbox, or refuse. */
  private async ownerRoom(project: string, owner: string | undefined) {
    if (!owner) return;
    const cap = this.o.maxPodsPerOwner ?? 5;
    const sel = `basefyio.com/role=sandbox,basefyio.com/owner-hash=${short(owner, 40)}`;
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent(sel)}`)) as { items: Pod[] };
    const live = (list.items ?? []).filter((p) => !p.metadata.deletionTimestamp && !finished(p));
    if (live.length < cap) return;
    const now = Date.now();
    const victim = live
      .map((p) => ({ p, project: p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '' }))
      .filter((c) => c.project !== project && !(this.inflight.get(c.project) ?? 0))
      .map((c) => ({ ...c, seen: this.lastSeen(c.p, c.project) }))
      .filter((c) => now - c.seen >= (this.o.evictIdleMs ?? 60_000))
      .sort((a, b) => a.seen - b.seen)[0];
    if (!victim) throw new CapacityError('sandbox capacity of this team reached', 'team');
    this.cache.delete(victim.project);
    await this.deletePod(victim.p.metadata.name);
    this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'evicted', reason: 'owner-cap', pod: victim.p.metadata.name });
  }

  /** An account (the owner of the team) holds at most maxPodsPerAccount sandboxes across its teams. */
  private async accountRoom(project: string, account: string | undefined) {
    const cap = this.o.maxPodsPerAccount;
    if (!account || !cap) return;
    const sel = `basefyio.com/role=sandbox,basefyio.com/account-hash=${short(account, 40)}`;
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent(sel)}`)) as { items: Pod[] };
    const live = (list.items ?? []).filter((p) => !p.metadata.deletionTimestamp && !finished(p));
    if (live.length < cap) return;
    const now = Date.now();
    const victim = live
      .map((p) => ({ p, project: p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '' }))
      .filter((c) => c.project !== project && !(this.inflight.get(c.project) ?? 0))
      .map((c) => ({ ...c, seen: this.lastSeen(c.p, c.project) }))
      .filter((c) => now - c.seen >= (this.o.evictIdleMs ?? 60_000))
      .sort((a, b) => a.seen - b.seen)[0];
    if (!victim) throw new CapacityError('sandbox capacity of this account reached', 'team');
    this.cache.delete(victim.project);
    await this.deletePod(victim.p.metadata.name);
    this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'evicted', reason: 'account-cap', pod: victim.p.metadata.name });
  }

  /**
   * At most maxTeams distinct teams hold sandboxes. A team without one takes a slot only from an idle single-pod team;
   * otherwise the platform is full for new teams (pool fill by many small teams).
   */
  private async teamRoom(project: string, owner: string | undefined) {
    const max = this.o.maxTeams;
    if (!max) return;
    const mine = owner ? short(owner, 40) : 'none';
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent('basefyio.com/role=sandbox')}`)) as { items: Pod[] };
    const live = (list.items ?? []).filter((p) => !p.metadata.deletionTimestamp && !finished(p));
    const held = new Map<string, Pod[]>();
    for (const p of live) {
      const o = p.metadata.labels?.['basefyio.com/owner-hash'] ?? 'none';
      held.set(o, [...(held.get(o) ?? []), p]);
    }
    if (held.has(mine) || held.size < max) return;
    const now = Date.now();
    const victim = [...held.values()]
      .filter((ps) => ps.length === 1)
      .map((ps) => ({ p: ps[0], project: ps[0].metadata.annotations?.[PROJECT_ANNOTATION] ?? '' }))
      .filter((c) => c.project !== project && !(this.inflight.get(c.project) ?? 0))
      .map((c) => ({ ...c, seen: this.lastSeen(c.p, c.project) }))
      .filter((c) => now - c.seen >= (this.o.evictIdleMs ?? 60_000))
      .sort((a, b) => a.seen - b.seen)[0];
    if (!victim) throw new CapacityError('sandbox capacity reached (teams)', 'global');
    this.cache.delete(victim.project);
    await this.deletePod(victim.p.metadata.name);
    this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'evicted', reason: 'team-slots', pod: victim.p.metadata.name });
  }

  /** The pod's /etc/hosts entries for the service names it must reach (it has no DNS). */
  private async hostAliases(): Promise<Array<{ ip: string; hostnames: string[] }>> {
    const names = new Set<string>(this.o.pinHosts ?? []);
    try {
      names.add(new URL(this.o.logSinkUrl).hostname);
    } catch { /* checked at start */ }
    const byIp = new Map<string, string[]>();
    for (const name of names) {
      if (!name || isIP(name.replace(/^\[|\]$/g, ''))) continue;
      const found = await lookup(name, { all: true, family: 4 });
      if (!found.length) throw new Error(`cannot resolve ${name} for the pod's hosts file`);
      const ip = found[0].address;
      byIp.set(ip, [...(byIp.get(ip) ?? []), name]);
    }
    return [...byIp].map(([ip, hostnames]) => ({ ip, hostnames }));
  }

  /**
   * At the pod cap (or when the quota refused a pod: `force`), evict the least recently used sandbox that has been
   * idle long enough; otherwise refuse.
   */
  private async makeRoom(project: string, force = false, owner?: string) {
    const max = this.o.maxPods ?? 200;
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent('basefyio.com/role=sandbox')}`)) as { items: Pod[] };
    const live = (list.items ?? []).filter((p) => !p.metadata.deletionTimestamp && !finished(p));
    if (!force && live.length < max) return;
    const now = Date.now();
    const minIdle = this.o.evictIdleMs ?? 60_000;
    const candidates = live
      .map((p) => ({ p, project: p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '', seen: 0 }))
      .filter((c) => c.project !== project && !(this.inflight.get(c.project) ?? 0))
      .map((c) => ({ ...c, seen: this.lastSeen(c.p, c.project) }))
      .filter((c) => now - c.seen >= minIdle)
      // The team holding the most sandboxes gives one up first; then the least recently used.
      .map((c) => ({ ...c, held: live.filter((p) => p.metadata.labels?.['basefyio.com/owner-hash'] === c.p.metadata.labels?.['basefyio.com/owner-hash']).length }))
      .sort((a, b) => b.held - a.held || a.seen - b.seen);
    let victim: { p: Pod; project: string } | undefined = candidates[0];
    let reason = 'idle';
    // Fair share (MEDIUM-2): a team below maxPods / teams may take a quiet pod of the team holding the most, so a
    // few teams keeping their sandboxes warm cannot hold them all. Pods in a call on this replica are never taken.
    const mine = owner ? short(owner, 40) : 'none';
    const held = new Map<string, number>();
    for (const p of live) {
      const o = p.metadata.labels?.['basefyio.com/owner-hash'] ?? 'none';
      held.set(o, (held.get(o) ?? 0) + 1);
    }
    const teams = new Set([...held.keys(), mine]).size;
    const fair = Math.max(1, Math.floor(max / teams));
    const ownHeld = held.get(mine) ?? 0;
    if (!victim && ownHeld < fair) {
      const quiet = this.o.fairIdleMs ?? 15_000;
      victim = live
        .map((p) => ({ p, project: p.metadata.annotations?.[PROJECT_ANNOTATION] ?? '', owner: p.metadata.labels?.['basefyio.com/owner-hash'] ?? 'none' }))
        .filter((c) => c.project !== project && c.owner !== mine && (held.get(c.owner) ?? 0) > fair && !(this.inflight.get(c.project) ?? 0))
        // The other replica's "in use until" counts (like the idle path): a pod in a call there is never quiet.
        .map((c) => ({ ...c, used: this.lastSeen(c.p, c.project) }))
        .filter((c) => now - c.used >= quiet)
        .sort((a, b) => (held.get(b.owner) ?? 0) - (held.get(a.owner) ?? 0) || a.used - b.used)[0];
      reason = 'fair-share';
    }
    // At or above its share, the team waits for its own pods (429); below it, the platform is full (503).
    if (!victim) throw new CapacityError('sandbox capacity reached', owner && ownHeld >= fair ? 'team' : 'global');
    this.cache.delete(victim.project);
    await this.deletePod(victim.p.metadata.name);
    this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'evicted', reason, pod: victim.p.metadata.name });
  }


  private async projectPods(project: string, role: 'sandbox' | 'build'): Promise<Pod[]> {
    const sel = `basefyio.com/role=${role},basefyio.com/project-hash=${short(project, 40)}`;
    const list = (await this.kube('GET', `${this.podsPath()}?labelSelector=${encodeURIComponent(sel)}`)) as { items: Pod[] };
    return (list.items ?? []).filter((p) => p.metadata.annotations?.[PROJECT_ANNOTATION] === project);
  }

  private async waitReady(name: string): Promise<Pod> {
    const deadline = Date.now() + (this.o.readyTimeoutMs ?? 90_000);
    for (;;) {
      const p = await this.getPod(name);
      if (p && ready(p)) return p;
      if (!p || finished(p) || p.metadata.deletionTimestamp) throw new Error(`pod ${name} ${p ? 'stopped' : 'is gone'}`);
      if (Date.now() > deadline) throw new Error(`pod ${name} not ready in time`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /**
   * Ready is not reachable: the NetworkPolicy controller adds a new pod's address to the router's egress allow rule
   * some time after the pod turns Ready (measured on ts_cluster 2026-12-15: refused for about 0.4-0.6 s after Ready).
   * Wait until the runtime answers its health route, so a build or a load is never sent into that window.
   */
  private async waitReachable(base: string) {
    if (this.o.reachableTimeoutMs === 0) return;
    const deadline = Date.now() + (this.o.reachableTimeoutMs ?? 20_000);
    for (;;) {
      try {
        const r = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(2_000) });
        await r.body?.cancel().catch(() => {});
        if (r.ok) return;
      } catch { /* not reachable yet */ }
      if (Date.now() > deadline) throw new Error(`pod at ${base} not reachable in time`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  private async waitGone(name: string) {
    const deadline = Date.now() + 30_000;
    while ((await this.getPod(name)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 300));
  }

  private url(p: Pod): string {
    return this.o.podUrl ? this.o.podUrl(p) : `http://${p.status!.podIP!.includes(':') ? `[${p.status!.podIP}]` : p.status!.podIP}:9000`;
  }

  private podsPath() {
    return `/api/v1/namespaces/${encodeURIComponent(this.o.namespace)}/pods`;
  }

  private async getPod(name: string): Promise<Pod | null> {
    try {
      return (await this.kube('GET', `${this.podsPath()}/${name}`)) as Pod;
    } catch (err) {
      if (err instanceof KubeError && err.status === 404) return null;
      throw err;
    }
  }

  private async deletePod(name: string) {
    try {
      await this.kube('DELETE', `${this.podsPath()}/${name}`, { kind: 'DeleteOptions', apiVersion: 'v1', gracePeriodSeconds: 12, propagationPolicy: 'Background' });
    } catch (err) {
      if (!(err instanceof KubeError && err.status === 404)) throw err;
    }
  }

  private warn(what: string, err: unknown) {
    this.log({ ts: new Date().toISOString(), kind: 'driver', decision: 'error', op: what, message: (err as Error)?.message });
  }

  private kube(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<unknown> {
    const token = (this.o.token ?? (() => readFileSync(`${SA_DIR}/token`, 'utf8').trim()))();
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const lib = this.api.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.request(
        {
          protocol: this.api.protocol,
          hostname: this.api.hostname,
          port: this.api.port || (this.api.protocol === 'https:' ? 443 : 80),
          method,
          path,
          ...(this.ca ? { ca: this.ca } : {}),
          headers: {
            accept: 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(payload ? { 'content-type': contentType, 'content-length': payload.length } : {}),
          },
          timeout: 15_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              try {
                resolve(text ? JSON.parse(text) : {});
              } catch {
                reject(new KubeError(status, 'invalid JSON from the API server'));
              }
              return;
            }
            let message = `HTTP ${status}`;
            try {
              message = (JSON.parse(text) as { message?: string }).message ?? message;
            } catch {
              /* plain text */
            }
            reject(new KubeError(status, `${method} ${path.split('?')[0]}: ${message}`));
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('API server timeout')));
      req.on('error', reject);
      req.end(payload);
    });
  }
}

function tryRead(p: string): string | undefined {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}
