/**
 * Plan → Agent handoff for the v2 AI panel (#161 stage 4, ai_panel_v2). Pure functions.
 *
 * A plan reply is handed to Agent mode as it stands: the SQL the person read in
 * the plan is the SQL the agent runs, in the same order, without asking the
 * model to write it again. Reads run on their own over the read-only path;
 * everything that changes data or schema waits for approval, as in any agent turn.
 */

import { parseMarkdown, sqlBlocksOf } from './ai-markdown';

/** At most this many statements per handoff (the saved history keeps 10 agent steps per turn). */
export const HANDOFF_MAX_STATEMENTS = 10;

export interface HandoffTurn {
  role: 'user' | 'assistant';
  content: string;
  mode?: 'ask' | 'plan' | 'agent';
  streaming?: boolean;
}

/** A settled plan reply with text can be handed to Agent mode. */
export function canHandOffPlan(m: HandoffTurn | undefined | null): boolean {
  return !!m && m.role === 'assistant' && m.mode === 'plan' && !m.streaming && !!m.content.trim();
}

/** The plan's SQL, in order: closed ```sql fences only (an unclosed fence is a cut-off reply). */
export function planSqlStatements(content: string): string[] {
  const blocks = parseMarkdown(content).filter((b) => b.t !== 'code' || b.closed);
  return sqlBlocksOf(blocks);
}

/** What the person asked for: the nearest user turn before the plan. */
export function planRequestFor(turns: HandoffTurn[], planIndex: number): string {
  for (let i = Math.min(planIndex, turns.length) - 1; i >= 0; i--) {
    if (turns[i].role === 'user') return turns[i].content;
  }
  return '';
}

export type HandoffPrepared =
  | { ok: true; sql: string[]; request: string; text: string }
  | { ok: false; reason: string };

/**
 * Everything a handoff needs, or why it cannot happen. `text` is the user turn
 * shown in the conversation; `request` is what the agent's answer is written for.
 */
export function prepareHandoff(turns: HandoffTurn[], planIndex: number): HandoffPrepared {
  const plan = turns[planIndex];
  if (!canHandOffPlan(plan)) return { ok: false, reason: 'Only a finished plan can be handed to Agent mode.' };
  const sql = planSqlStatements(plan.content);
  if (sql.length > HANDOFF_MAX_STATEMENTS) {
    return {
      ok: false,
      reason: `This plan has ${sql.length} SQL blocks; Agent mode takes at most ${HANDOFF_MAX_STATEMENTS} at a time. Ask for a shorter plan, or run the blocks one by one.`,
    };
  }
  const request = planRequestFor(turns, planIndex);
  const text = sql.length
    ? `Run the plan above in Agent mode (${sql.length} SQL ${sql.length === 1 ? 'block' : 'blocks'}).`
    : 'Carry out the plan above in Agent mode.';
  return { ok: true, sql, request: request || 'Carry out the plan above.', text };
}
