/**
 * Where a project's calls go. The router asks its driver for a target (base URL and the token that runtime
 * accepts) before every relay.
 *
 * - static: a fixed list of runtimes shared by every project (compose, self-host, CI). One trust domain: the runtimes
 *   hold the router's runtime token, and their log batches are trusted for any project.
 * - kubernetes (k8s-driver.ts): one sandbox pod per project and one pod per build, each with a token derived for its
 *   project (fn-wire.ts projectRuntimeToken). A pod's log batches can only speak for its own project.
 */
import { createHash } from 'node:crypto';

export interface Target {
  base: string;
  token: string;
}

export interface RuntimeDriver {
  readonly kind: 'static' | 'kubernetes';
  /** The runtime that loads and runs this project's functions; created on demand by the kubernetes driver. */
  target(project: string, owner?: string, account?: string): Promise<Target>;
  /** A runtime for one build; `release` ends it (the kubernetes driver deletes the build pod). */
  buildTarget(project: string, owner?: string, account?: string): Promise<Target & { release(): Promise<void> }>;
  /** The project's functions are unloaded (all of them, e.g. on project delete). Returns false when nothing ran. */
  unload(project: string): Promise<Target | null>;
  /** A call for the project ended (idle bookkeeping). Called once after every `target`. */
  touch(project: string): void;
  /** The target still serves this project (checked before a load sends secrets); false drops it from the cache. */
  verify?(project: string, target: Target): Promise<boolean>;
  /** The target of the project did not answer; the driver checks it again on the next call. */
  unreachable?(project: string): void;
  /** Projects with a live sandbox or build (kubernetes driver only; the API's orphan sweep reads it). */
  projects?(): Promise<string[]>;
  /** Pod counts by role as of the last sweep, for the metrics (kubernetes driver only). */
  stats?(): { sandbox: number; build: number } | null;
  close(): Promise<void>;
}

export function runtimeFor(project: string, urls: string[]): string {
  const h = createHash('sha256').update(project).digest();
  return urls[h.readUInt32BE(0) % urls.length];
}

export class StaticDriver implements RuntimeDriver {
  readonly kind = 'static' as const;
  private readonly urls: string[];
  private readonly token: string;
  constructor(urls: string[], token: string) {
    if (!urls.length) throw new Error('FN_RUNTIME_URLS is required');
    this.urls = urls;
    this.token = token;
  }
  async target(project: string): Promise<Target> {
    return { base: runtimeFor(project, this.urls), token: this.token };
  }
  async buildTarget(project: string) {
    return { ...(await this.target(project)), release: async () => {} };
  }
  async unload(project: string): Promise<Target | null> {
    return this.target(project);
  }
  touch(): void {}
  async close(): Promise<void> {}
}
