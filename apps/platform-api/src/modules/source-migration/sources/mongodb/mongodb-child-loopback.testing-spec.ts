/**
 * Test-only child entry: the production child (mongodb-child.ts) with the loopback dialer of the pg-backed specs,
 * so a local throwaway mongod can stand in for a source, and no DNS. Named *-spec.ts so the build leaves it out
 * and jest does not run it as a suite.
 */
import { join } from 'path';
import { LoopbackDialer } from '../postgres/loopback-dialer.testing-spec';
import type { ChildEntry } from './mongodb-child-session';
import { runMongoChild } from './mongodb-child';

const noDns = {
  resolveSrv: async () => {
    throw Object.assign(new Error('no'), { code: 'ENOTFOUND' });
  },
  resolveTxt: async () => [],
};

export const LOOPBACK_CHILD: ChildEntry = {
  file: join(__dirname, 'mongodb-child-loopback.testing-spec.ts'),
  execArgv: ['-r', 'ts-node/register/transpile-only'],
};

if (require.main === module) runMongoChild(() => ({ dialer: new LoopbackDialer(true), dns: noDns as any }));
