import { z } from 'zod';

// Zod compiles object schemas with `new Function` when it can. The Content-Security-Policy (lib/csp.ts)
// does not allow that; without this line the first schema would try, fail and post a violation report.
// It has to run before any schema is built, so import `z` from here instead of from 'zod'.
z.config({ jitless: true });

export { z };
