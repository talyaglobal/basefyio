import { splitStatements } from './sql-lexer';

/**
 * The first statement of a script that opens or ends a transaction (BEGIN, START
 * TRANSACTION, COMMIT, END, ROLLBACK, ABORT, PREPARE TRANSACTION), or null.
 *
 * A dry run wraps scripts in a transaction it always rolls back; a COMMIT inside
 * one would make the "dry" run write for real, so such a script is refused before
 * anything runs. `ROLLBACK TO [SAVEPOINT]` stays inside the transaction and is
 * allowed, as is `BEGIN ATOMIC` inside a function body (part of its CREATE).
 */
export function findTransactionControl(sql: string): string | null {
  for (const st of splitStatements(sql)) {
    const words = st.tokens.filter((t) => t.type === 'word').map((t) => t.upper);
    const [first, second] = words;
    if (!first) continue;
    if (first === 'BEGIN' || first === 'COMMIT' || first === 'END' || first === 'ABORT') return first;
    if (first === 'START' && second === 'TRANSACTION') return 'START TRANSACTION';
    if (first === 'ROLLBACK' && second !== 'TO') {
      // ROLLBACK [WORK|TRANSACTION] TO SAVEPOINT x stays in the transaction.
      if (!((second === 'WORK' || second === 'TRANSACTION') && words[2] === 'TO')) return 'ROLLBACK';
    }
    if (first === 'PREPARE' && second === 'TRANSACTION') return 'PREPARE TRANSACTION';
  }
  return null;
}
