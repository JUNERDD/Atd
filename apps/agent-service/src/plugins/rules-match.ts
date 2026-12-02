import { createContext, Script } from 'node:vm';

/**
 * Plugin-authored patterns under a deadline (C20). A pattern runs synchronously on input the model
 * controls, so a catastrophic one (`^(a+)+$` on a long run of `a` and one other character) would
 * hold the service's event loop. Each evaluation runs in a `node:vm` script with a timeout, which
 * V8 enforces by interrupting the running regular expression, and reads at most
 * `MAX_MATCHED_CHARS` of each field. Callers decide what an evaluation that ran out of time means.
 */

/** How long one evaluation (every pattern of one rule against one call) may run. */
export const PATTERN_DEADLINE_MS = 50;
/** Characters of a field its pattern reads; the rest of a longer value is not matched. */
export const MAX_MATCHED_CHARS = 65536;

/** How an evaluation ended: every pattern matched, one did not, or it ran out of time. */
export type PatternOutcome = 'matched' | 'missed' | 'timed-out';

// One context serves every evaluation: they run synchronously, one at a time.
const context = createContext({ patterns: [], texts: [] });
const testAll = new Script('patterns.every((pattern, index) => pattern.test(texts[index]))');

/** Whether every pattern matches the text at the same index, within the deadline. */
export function testPatterns(
  patterns: readonly RegExp[],
  texts: readonly string[],
): PatternOutcome {
  if (!patterns.length) return 'matched';
  context.patterns = patterns;
  context.texts = texts.map((text) => text.slice(0, MAX_MATCHED_CHARS));
  try {
    const matched: unknown = testAll.runInContext(context, { timeout: PATTERN_DEADLINE_MS });
    return matched === true ? 'matched' : 'missed';
  } catch (error) {
    if (isTimeout(error)) return 'timed-out';
    throw error;
  } finally {
    context.patterns = [];
    context.texts = [];
  }
}

/** The timeout's error comes from the context's realm, so it is no `instanceof Error` here. */
function isTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
  );
}
