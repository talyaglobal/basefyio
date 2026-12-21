/**
 * Process-level safety net: every promise rejection and every uncaught exception leaves a log line.
 *
 * Node 22 ends the process on an unhandled promise rejection, and the API has `void this.x()` call
 * sites that can reject. Without a handler the only trace is Node's raw stderr dump, with no pod,
 * uptime or boot role beside it.
 *
 * - `unhandledRejection`: logged with context, the process keeps running. A fire-and-forget task that
 *   failed has not corrupted the process; ending it would drop every in-flight request of a pod.
 * - `uncaughtExceptionMonitor`: logged with context, and Node still ends the process (exit code 1).
 *   After an uncaught exception the state is undefined, so the default stays; Kubernetes restarts the
 *   pod. The monitor event is observation only, so this never changes the exit behaviour.
 *
 * Idempotent. Installed by `main.ts` before anything else runs.
 */
import { Logger } from '@nestjs/common';

const INSTALLED = Symbol.for('basefyio.processErrorHandlers');
const logger = new Logger('ProcessError');

/** Message and stack of anything thrown or rejected; never a connection string. */
export function describeThrown(reason: unknown): { message: string; stack?: string } {
  const strip = (s: string) => s.replace(/postgres(?:ql)?:\/\/\S+|mongodb(?:\+srv)?:\/\/\S+|redis:\/\/\S+/gi, '<url>');
  if (reason instanceof Error) {
    return { message: strip(`${reason.name}: ${reason.message}`).slice(0, 500), stack: reason.stack ? strip(reason.stack).slice(0, 4000) : undefined };
  }
  let text: string;
  try {
    text = typeof reason === 'string' ? reason : JSON.stringify(reason) ?? String(reason);
  } catch {
    text = String(reason);
  }
  return { message: `non-Error ${typeof reason} thrown: ${strip(text).slice(0, 500)}` };
}

function context(): string {
  return `pid=${process.pid} uptime=${Math.round(process.uptime())}s host=${process.env.HOSTNAME ?? 'unknown'} role=${process.env.MIGRATION_WORKER === 'only' ? 'migration-worker' : process.env.COMPUTE_WORKER === 'only' ? 'compute-worker' : 'api'}`;
}

export function onUnhandledRejection(reason: unknown): void {
  const { message, stack } = describeThrown(reason);
  logger.error(`unhandledRejection (process keeps running): ${message} [${context()}]`, stack);
}

export function onUncaughtExceptionMonitor(err: unknown, origin: string): void {
  const { message, stack } = describeThrown(err);
  logger.error(`${origin === 'unhandledRejection' ? 'unhandledRejection (fatal)' : 'uncaughtException'}: ${message} [${context()}]; the process exits`, stack);
}

export function installProcessErrorHandlers(proc: NodeJS.Process = process): void {
  if ((proc as any)[INSTALLED]) return;
  (proc as any)[INSTALLED] = true;
  proc.on('unhandledRejection', onUnhandledRejection);
  proc.on('uncaughtExceptionMonitor', onUncaughtExceptionMonitor);
}
