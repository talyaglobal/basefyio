import type { ComputeTierId } from '../projects/project-compute';
import type { DedicatedDbDriverName } from './compute/compute-settings';

export interface ProvisionPgOptions {
  projectId: string;
  projectSlug: string;
  memoryMb: number;
  cpuMillis: number;
  /** The size chosen; the kubernetes driver sizes Postgres by it (the docker driver uses memory and CPU). */
  tier?: ComputeTierId;
}

/** What provisionPostgres answers, whatever the driver. */
export interface ProvisionedPostgres {
  host: string;
  port: number;
  adminUser: string;
  adminPassword: string;
  /** Docker: the container. Kubernetes: the CNPG cluster. */
  containerName: string;
  /** Docker: the volume. Kubernetes: the instance's volume claim. */
  volumeName: string;
}

/**
 * Where a dedicated database runs. `docker` (default) is a container on the compose network;
 * `kubernetes` is a CNPG cluster made by the compute worker (DEDICATED_DB_DRIVER).
 */
export interface DedicatedDbDriver {
  readonly name: DedicatedDbDriverName;
  /** Whether this driver can provision right now (Docker answered; the queue is always there). */
  isAvailable(): boolean;
  /** Provision, or throw having removed whatever was made. */
  provisionPostgres(opts: ProvisionPgOptions): Promise<ProvisionedPostgres>;
  /** Remove a database that was provisioned but never recorded (a refused create). */
  discardPostgres(containerName: string, volumeName?: string): Promise<void>;
}
