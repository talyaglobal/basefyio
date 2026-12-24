import { createContext, Script } from 'vm';

/** Longest one pattern may run on one value. An ordinary pattern needs microseconds. */
export const PATTERN_TIMEOUT_MS = 100;

/** Thrown when a pattern did not finish in time; the caller names the field. */
export class PatternTimeoutError extends Error {
  constructor() {
    super('The pattern took too long to check');
    this.name = 'PatternTimeoutError';
  }
}

const context = createContext(Object.create(null));
const script = new Script('new RegExp(pattern, "u").test(value)');

/**
 * Whether `value` matches a pattern a project defined; null when the pattern is not a valid
 * expression. The match runs under a time limit: some expressions need exponential time on a
 * short value, and without a limit one of them would hold up every other request.
 */
export function testPattern(pattern: string, value: string): boolean | null {
  context.pattern = pattern;
  context.value = value;
  try {
    return script.runInContext(context, { timeout: PATTERN_TIMEOUT_MS }) as boolean;
  } catch (err: any) {
    if (err?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new PatternTimeoutError();
    return null;
  } finally {
    context.pattern = '';
    context.value = '';
  }
}
