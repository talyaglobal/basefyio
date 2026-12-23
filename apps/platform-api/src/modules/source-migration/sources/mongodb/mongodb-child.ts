/**
 * The MongoDB driver's process (mongodb-child-protocol.ts). Forked by mongodb-child-session.ts from the same dist,
 * one per session. It gets its credentials over IPC only (never argv or env), sees a minimal environment, runs the
 * driver behind the same SafeDialer checks as before on every socket, answers one request at a time, stops itself
 * at its memory ceiling and exits when its parent goes away.
 */
import type { Document } from 'mongodb';
import { publicDns, SafeDialer } from '../../net/safe-dial';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import {
  CHILD_OVER_LIMIT_EXIT,
  decodeDocument,
  encodeDocument,
  encodeValue,
  type ChildFailure,
  type ChildMessage,
  type ParentMessage,
} from './mongodb-child-protocol';
import { classifyMongoError, MongoSource, type MongoDns, type MongoReader } from './mongodb-source';

export interface ChildDial {
  dialer: SafeDialer;
  /** Test seam (a loopback child entry): DNS answers for SRV/TXT. */
  dns?: MongoDns;
}

/** Production: the dialer the api used to build, from the few variables the child sees. */
export function productionDial(log: (text: string) => void): ChildDial {
  return { dialer: new SafeDialer({ warn: log, publicDns: publicDns() }) };
}

function send(msg: ChildMessage): Promise<void> {
  return new Promise((resolve) => {
    if (!process.send || !process.connected) return resolve();
    process.send(msg, undefined, undefined, () => resolve());
  });
}

function failure(err: unknown, secrets: string[]): ChildFailure {
  const code = err instanceof SourceError ? err : classifyMongoError(err);
  const raw = (code as { cause?: unknown }).cause ?? err;
  const reason = (code as { reason?: unknown }).reason;
  return {
    code: code.code,
    message: code.message,
    ...(typeof reason === 'string' ? { reason } : {}),
    detail: redactSecrets(String((raw as Error)?.message ?? raw), secrets).slice(0, 500),
  };
}

/** Runs the child: `dial` builds the dialer (production, or a loopback one in a test entry). */
export function runMongoChild(dial: (log: (text: string) => void) => ChildDial): void {
  const log = (text: string) => void send({ t: 'log', text: String(text).slice(0, 500) });
  let reader: MongoReader | null = null;
  let secrets: string[] = [];
  let maxRss = Number.POSITIVE_INFINITY;
  let queue: Promise<void> = Promise.resolve();

  // Dies with its parent: the IPC channel closes when the parent exits, however it exits.
  process.on('disconnect', () => process.exit(0));
  // Its own memory check, beside the parent's watchdog: a reply the driver is still buffering is stopped here too.
  const self = setInterval(() => {
    if (process.memoryUsage.rss() > maxRss) process.exit(CHILD_OVER_LIMIT_EXIT);
  }, 50);
  self.unref();

  const handle = async (msg: ParentMessage): Promise<void> => {
    try {
      if (msg.t === 'open') {
        maxRss = msg.config.maxRssBytes;
        secrets = [msg.creds.password].filter(Boolean);
        const { dialer, dns } = dial(log);
        const session = await new MongoSource({
          ...(dns ? { dns } : {}),
          ...(msg.config.plainForTests ? { plainForTests: true } : {}),
          ...(msg.config.connectTimeoutMs ? { connectTimeoutMs: msg.config.connectTimeoutMs } : {}),
          ...(msg.config.serverSelectionTimeoutMs ? { serverSelectionTimeoutMs: msg.config.serverSelectionTimeoutMs } : {}),
        }).open(msg.creds, dialer);
        reader = session.reader;
        await send({ t: 'opened', id: msg.id, database: session.database, member: session.member, hello: encodeValue((session as unknown as { hello: Document }).hello) });
        return;
      }
      if (msg.t === 'close') {
        await reader?.close().catch(() => undefined);
        reader = null;
        await send({ t: 'ok', id: msg.id });
        process.exit(0);
      }
      if (!reader) throw new SourceError('unreachable', 'The session is not open.');
      switch (msg.op) {
        case 'command':
          return send({ t: 'ok', id: msg.id, value: encodeValue(await reader.command(msg.cmd)) });
        case 'listCollections':
          return send({ t: 'ok', id: msg.id, value: encodeValue(await reader.listCollections()) });
        case 'listDatabases':
          return send({ t: 'ok', id: msg.id, value: encodeValue(await reader.listDatabases()) });
        case 'listIndexes':
          return send({ t: 'ok', id: msg.id, value: encodeValue(await reader.listIndexes(msg.collection)) });
        case 'estimatedCount':
          return send({ t: 'ok', id: msg.id, value: encodeValue(await reader.estimatedCount(msg.collection)) });
        case 'find': {
          const page = await reader.find(msg.collection, decodeDocument(msg.filter), msg.opts);
          // One page at a time: the next one is read only when the parent asks for it.
          return send({ t: 'ok', id: msg.id, docs: page.map((d) => encodeDocument(d.doc)), sizes: page.map((d) => d.size) });
        }
        default:
          throw new SourceError('not_supported', 'Unknown request.');
      }
    } catch (err) {
      await send({ t: 'err', id: msg.id, error: failure(err, secrets) });
    }
  };

  process.on('message', (msg: ParentMessage) => {
    queue = queue.then(() => handle(msg));
  });
  void send({ t: 'ready' });
}

if (require.main === module) runMongoChild(productionDial);
