// Side-effect import: the first lines of every entry point that uses pg (main.ts, scripts/rag-embedding-gc.ts).
// See pg-idle-error-guard.ts for what it does and why.
import { installPgIdleErrorGuard } from './pg-idle-error-guard';

installPgIdleErrorGuard();
