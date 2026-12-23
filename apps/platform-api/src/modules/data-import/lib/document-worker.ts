/**
 * Thread that reads an Excel or JSON import file. Both formats are parsed in one piece, which takes
 * seconds and several times the file's size in memory; here neither can hold up or end the API.
 * Protocol: rows are sent one batch per 'next' message, so only one batch is ever on its way.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { ImportFileError, readDocument, type DocumentRequest } from './file-parser';

export type DocumentMessage =
  | { kind: 'ready'; headers: string[]; total: number; encoding?: string }
  | { kind: 'rows'; rows: unknown[][] }
  | { kind: 'error'; message: string; fileProblem: boolean };

const port = parentPort!;
const send = (m: DocumentMessage) => port.postMessage(m);

try {
  const { bytes, format, firstRowIsHeader, encoding, chunkSize } = workerData as DocumentRequest;
  const doc = readDocument(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), format, firstRowIsHeader, encoding);
  let at = 0;
  port.on('message', () => {
    send({ kind: 'rows', rows: doc.rows.slice(at, at + chunkSize) });
    at += chunkSize;
  });
  send({ kind: 'ready', headers: doc.headers, total: doc.rows.length, encoding: doc.encoding });
} catch (err: any) {
  send({ kind: 'error', message: err?.message ?? String(err), fileProblem: err instanceof ImportFileError });
}
