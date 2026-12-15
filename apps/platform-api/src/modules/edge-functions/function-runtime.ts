/**
 * The seam between the control plane and whatever runs function code. The API never runs customer
 * code itself and never talks to the Kubernetes API for functions; a driver talks to the function
 * router (Stage 2) or, by default, says that no runtime exists on this server.
 */

export const FUNCTION_RUNTIME = Symbol('FUNCTION_RUNTIME');

export interface FunctionBuildRequest {
  projectId: string;
  functionId: string;
  slug: string;
  versionId: string;
  versionNumber: number;
  sourceSha256: string;
  entrypoint: string;
  /** The project's team: the router caps builds per team (MEDIUM-2). */
  ownerId?: string;
  /** The account that owns the team (its first owner): the router caps sandboxes per account. */
  accountId?: string;
  /** The stored (re-packed) source archive. The router holds no storage credential, so it is sent along. */
  source: Buffer;
}

export interface FunctionBuildResult {
  status: 'READY' | 'FAILED';
  log: string;
  /** The built ESM bundle; the control plane stores it and records its sha256 and size. */
  bundle?: Buffer;
  /** Only for drivers that store the bundle themselves (tests). */
  bundleKey?: string;
  bundleSha256?: string;
}

export interface FunctionLoadRequest {
  projectId: string;
  slug: string;
  versionId: string;
  /** Changes whenever the environment, keys, egress grant or limits change: the runtime reloads then. */
  envDigest: string;
  bundle: Buffer;
  bundleSha256: string;
  env: Record<string, string>;
  limits: { wallClockMs: number; cpuMs: number; memoryMb: number; concurrency: number };
  /** The project's team: the router caps sandboxes per team (N4). */
  ownerId?: string;
  /** The account that owns the team (its first owner): the router caps sandboxes per account. */
  accountId?: string;
}

export interface FunctionInvokeRequest {
  projectId: string;
  slug: string;
  /** '' or '/sub/path', already percent-encoded as received. */
  subpath: string;
  /** '' or '?a=b'. */
  search: string;
  method: string;
  headers: Record<string, string>;
  body: Buffer | null;
  wallClockMs: number;
  signal?: AbortSignal;
  /** The project's team: the router caps sandboxes per team (N4). */
  ownerId?: string;
  /** The account that owns the team (its first owner): the router caps sandboxes per account. */
  accountId?: string;
}

export interface FunctionRuntime {
  /** "none" when no runtime is configured on this server. */
  readonly kind: 'none' | 'router';
  /** Whether calls and builds can be served at all. */
  available(): boolean;
  /** Build an uploaded version into a bundle. Never throws: a failure is a FAILED result with a log. */
  build(request: FunctionBuildRequest): Promise<FunctionBuildResult>;
  /** Push a bundle and its environment to the runtime that serves the project. */
  load?(request: FunctionLoadRequest): Promise<{ ok: boolean; status: number; code?: string; message?: string }>;
  /** Relay one call; the response streams. Throws only when the runtime cannot be reached. */
  invoke?(request: FunctionInvokeRequest): Promise<Response>;
  /** Stop everything the runtime runs for the project (its sandbox). Throws when the runtime cannot be reached. */
  unload?(projectId: string): Promise<void>;
  /** The projects the runtime holds sandboxes or builds for right now (the orphan sweep compares them with the database). */
  listProjects?(): Promise<string[]>;
}

export const RUNTIME_NOT_AVAILABLE_LOG = 'The functions runtime is not available on this server. The upload was stored; no build ran.';

/** Default driver: nothing runs, every build is FAILED with a plain reason. */
export class NullFunctionRuntime implements FunctionRuntime {
  readonly kind = 'none' as const;

  available(): boolean {
    return false;
  }

  async build(): Promise<FunctionBuildResult> {
    return { status: 'FAILED', log: RUNTIME_NOT_AVAILABLE_LOG };
  }
}
