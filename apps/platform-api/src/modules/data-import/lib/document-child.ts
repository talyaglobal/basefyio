/**
 * Process that reads an Excel or JSON import file. Both formats are parsed in one piece, which takes
 * seconds and several times the file's size in memory; here neither can hold up or end the API.
 * A thread would not do: the --max-old-space-size the API is started with overrides a thread's own limit.
 * Protocol: the file comes on standard input, then rows are sent one batch per message received,
 * so only one batch is ever on its way.
 */
import { writeFileSync } from 'node:fs';
import { ImportFileError, readDocument, type DocumentRequest } from './file-parser';

export type DocumentMessage =
  | { kind: 'ready'; headers: string[]; total: number; encoding?: string }
  | { kind: 'rows'; rows: unknown[][] }
  | { kind: 'error'; message: string; code?: string; details?: Record<string, unknown>; fileProblem: boolean };

const send = (m: DocumentMessage) => void process.send!(m);

async function main(): Promise<void> {
  try {
    // Should the container run out of memory, this process is the one to end.
    writeFileSync('/proc/self/oom_score_adj', '1000');
  } catch {
    /* not Linux */
  }
  const { size, format, firstRowIsHeader, encoding, chunkSize } = JSON.parse(process.argv[2]) as DocumentRequest;
  const file = Buffer.allocUnsafe(size);
  let got = 0;
  for await (const piece of process.stdin as AsyncIterable<Buffer>) got += piece.copy(file, got);
  if (got !== size) throw new Error('The import file ended earlier than expected.');
  const doc = readDocument(file, format, firstRowIsHeader, encoding);
  let at = 0;
  process.on('message', () => {
    send({ kind: 'rows', rows: doc.rows.slice(at, at + chunkSize) });
    at += chunkSize;
  });
  send({ kind: 'ready', headers: doc.headers, total: doc.rows.length, encoding: doc.encoding });
}

process.on('disconnect', () => process.exit(0)); // the API is gone, nobody reads the answer
main().catch((err) =>
  send(
    err instanceof ImportFileError
      ? { kind: 'error', message: err.message, code: err.refusal.code, details: err.refusal.details, fileProblem: true }
      : { kind: 'error', message: err?.message ?? String(err), fileProblem: false },
  ),
);
