/**
 * Test-only dialer for the pg-backed specs: the real SafeDialer (name check, connect to the checked address, TLS
 * options, re-check on every connection) with one change, loopback addresses are allowed so a local throwaway
 * server can stand in for a source. Named *-spec.ts so the build leaves it out and jest does not run it.
 *
 * `plain: true` is for a test server without TLS (the CI service container): the pool connects without TLS and the
 * schema dump's child gets sslmode=disable. Production code has no such switch.
 */
import type { ChildProcess, SpawnOptions } from 'child_process';
import { spawn } from 'child_process';
import type { PoolConfig } from 'pg';
import { SafeDialer, type Resolver, type SourceTls } from '../../net/safe-dial';
import type { PgWireLimits } from '../../net/pg-wire-meter';
import { dumpSchemaWithChild } from '../../schema/pg-dump-child';

export class LoopbackDialer extends SafeDialer {
  checks = 0;

  constructor(private readonly plain = false, resolve?: Resolver) {
    super({ denyCidrs: '', warn: () => undefined, ...(resolve ? { resolve } : {}) });
  }

  isAllowedAddress(address: string): boolean {
    const bare = String(address).replace(/^\[|\]$/g, '');
    return bare === '127.0.0.1' || bare === '::1' || super.isAllowedAddress(address);
  }

  async check(host: string, port: number) {
    this.checks++;
    return super.check(host, port);
  }

  pgPoolConfig(
    params: Omit<PoolConfig, 'ssl' | 'host' | 'port' | 'Client' | 'connectionString' | 'stream'> & { host: string; port: number },
    tls: SourceTls = {},
    wire?: PgWireLimits,
  ): PoolConfig {
    const cfg = super.pgPoolConfig(params, tls, wire);
    return this.plain ? { ...cfg, ssl: false } : cfg;
  }
}

/** The pg_dump child as production runs it; for a server without TLS, its sslmode is turned off. */
export function testDumper(plain: boolean, bin?: string): typeof dumpSchemaWithChild {
  return (target, opts) =>
    dumpSchemaWithChild(target, {
      ...opts,
      ...(bin ? { bin } : {}),
      spawnFn: (cmd: string, args: string[], o: SpawnOptions): ChildProcess =>
        spawn(cmd, plain ? args.map((a) => a.replace(/sslmode='(?:require|verify-full)'/, "sslmode='disable'")) : args, o),
    });
}
